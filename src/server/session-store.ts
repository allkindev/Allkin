import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLKIN_DIR } from "../config.js";
import { preferences } from "../preferences.js";

/* ============================================================================
   Sessions et appareils mémorisés
   ----------------------------------------------------------------------------
   Deux jetons, deux rôles distincts :

   - le jeton d'APPAREIL (cookie long, un an) dit « ce navigateur est le tien ».
     Seul, il n'ouvre RIEN : il ne sert qu'à avoir le droit de présenter un code
     PIN. Un téléphone volé sans le PIN ne donne donc pas accès à Allkin.
   - le jeton de SESSION (cookie court) est le seul qui ouvre l'API et le
     WebSocket. On l'obtient avec le mot de passe complet, ou avec le PIN
     lorsqu'un jeton d'appareil valide accompagne la demande.

   Le tout est persisté sur disque : avant ça, tout redémarrage du service
   (systemd, mise à jour) déconnectait chaque appareil, ce qui rend un
   « se souvenir de cet appareil » impossible à tenir.

   Les jetons ne sont jamais stockés en clair — seulement leur SHA-256. Ils font
   256 bits d'aléa, il n'y a donc rien à saler : une lecture du fichier ne rend
   aucun cookie réutilisable.
   ========================================================================== */

export const SESSIONS_PATH = join(ALLKIN_DIR, "sessions.json");

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 jours
const DEVICE_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 an
/** Inactivity after which a session tied to a device locks (the interface
 *  then asks for the unlock code, not the password). A preference: read at
 *  every check, so a change applies to open sessions too. */
export function idleTimeoutMs(): number {
  return preferences().lockAfterMinutes * 60 * 1000;
}
/** Codes PIN faux successifs avant que l'appareil ne soit oublié — au-delà, il
 *  faut repasser par le mot de passe complet. C'est ce compteur, et lui seul,
 *  qui rend 6 chiffres suffisants. */
export const PIN_MAX_ATTEMPTS = 5;

/** The binding of a setup session opened while the machine had no credential
 *  (see boundToCurrent). Never a fingerprint: those are 64 hex characters. */
const NO_CREDENTIAL = "none";

interface DeviceRecord {
  id: string;
  tokenHash: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: number;
  failedPins: number;
  /** Empreinte de l'identifiant qui a ouvert cet appareil (voir credential). */
  credential?: string;
}

interface SessionRecord {
  tokenHash: string;
  /** null = session ouverte au mot de passe sur un appareil non mémorisé : pas
   *  de verrouillage par inactivité, il n'y aurait rien pour la rouvrir. */
  deviceId: string | null;
  createdAt: string;
  lastSeenAt: number;
  expiresAt: number;
  /** Session ouverte avec le code de première connexion : elle ne donne accès
   *  à rien tant que l'utilisateur n'a pas choisi son mot de passe. */
  mustChangePassword?: boolean;
  /**
   * Empreinte de l'identifiant qui a ouvert la session : le mot de passe, ou
   * le mot de passe de première connexion. Une session ne vaut que tant que
   * cet identifiant est celui de config.json — mot de passe changé,
   * configuration réinitialisée ou effacée, et elle tombe. Sans ce lien, un
   * cookie d'une installation précédente ouvrait la machine réinstallée sans
   * rien demander. Absente (sessions d'avant ce contrôle) = refusée.
   */
  credential?: string;
}

interface StoreFile {
  devices: DeviceRecord[];
  sessions: SessionRecord[];
}

export interface PublicDevice {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface AuthStore {
  createSession(deviceId: string | null, options?: { mustChangePassword?: boolean }): string;
  /** Renvoie l'id d'appareil lié (ou null) et l'obligation de changer de mot de
   *  passe si la session est valide, sinon `undefined`. Met à jour
   *  l'horodatage d'activité au passage. */
  verifySession(token: string | undefined): { deviceId: string | null; mustChangePassword: boolean } | undefined;
  /** Lève l'obligation, une fois le mot de passe choisi — et rattache la
   *  session à ce nouveau mot de passe, sans quoi elle tomberait avec le code. */
  clearMustChangePassword(token: string | undefined): void;
  revokeSession(token: string | undefined): void;
  /** Révoque toutes les sessions, sauf éventuellement `keepToken` — celle de
   *  qui vient de choisir son mot de passe n'a pas à tomber avec les autres. */
  revokeAllSessions(keepToken?: string): void;

  createDevice(label: string): string;
  verifyDevice(token: string | undefined): DeviceRecord | undefined;
  /** Renvoie le nombre d'essais restants ; à 0 l'appareil est oublié. */
  registerPinFailure(deviceId: string): number;
  resetPinFailures(deviceId: string): void;
  forgetDevice(token: string | undefined): void;
  /** Oublie tous les appareils. Les sessions qui en dépendaient tombent — c'est
   *  le geste qu'on fait après un vol —, sauf `keepSessionToken`, qui est
   *  simplement détachée : celui qui appuie sur le bouton ne doit pas se
   *  déconnecter lui-même. */
  forgetAllDevices(keepSessionToken?: string): void;
  listDevices(currentToken: string | undefined): PublicDevice[];
  deviceCount(): number;
  /** Vrai tant que le jeton correspond à une session encore valide — sert à
   *  fermer les WebSockets d'une session révoquée ou expirée. */
  isLiveSession(token: string | undefined): boolean;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function emptyFile(): StoreFile {
  return { devices: [], sessions: [] };
}

function readStoreFile(): StoreFile {
  if (!existsSync(SESSIONS_PATH)) return emptyFile();
  try {
    const parsed = JSON.parse(readFileSync(SESSIONS_PATH, "utf-8")) as Partial<StoreFile>;
    return {
      devices: Array.isArray(parsed.devices) ? parsed.devices : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    };
  } catch {
    // Fichier illisible : on repart à zéro plutôt que d'empêcher le démarrage.
    // Le coût est une reconnexion, pas une perte de données.
    return emptyFile();
  }
}

/**
 * `currentCredential` gives the fingerprint of the credential in force in
 * config.json, or null when there is none — in which case no device and no
 * session is valid, but the setup sessions opened while there was none
 * (see boundToCurrent).
 */
export function createAuthStore(currentCredential: () => string | null): AuthStore {
  const data = readStoreFile();

  /** True when the record was opened with the credential in force. A machine
   *  that has no credential at all — neither a password nor a first sign-in
   *  password, a development clone listening on itself only — keeps the setup
   *  sessions opened while it had none (POST /api/setup/begin), and those
   *  alone: once a credential exists, NO_CREDENTIAL matches no fingerprint
   *  (always 64 hex characters) and they fall like the rest. */
  function boundToCurrent(record: { credential?: string; mustChangePassword?: boolean }): boolean {
    const current = currentCredential();
    if (current === null) return record.credential === NO_CREDENTIAL && record.mustChangePassword === true;
    return record.credential === current;
  }

  /** What a new record is bound to: the credential in force, or — for a setup
   *  session on a machine that has none yet — NO_CREDENTIAL. Anything else
   *  opened without a credential stays unbound, hence refused. */
  function bindingFor(options?: { mustChangePassword?: boolean }): { credential?: string } {
    const current = currentCredential();
    if (current) return { credential: current };
    return options?.mustChangePassword ? { credential: NO_CREDENTIAL } : {};
  }

  /** Once the machine has a credential, the setup sessions opened while it
   *  had none are not only refused: they leave the store, so that a
   *  credential removed later (config.json wiped again) does not bring them
   *  back. Run on every check — whatever request comes first after a
   *  credential appears forgets them. */
  function forgetUnownedSessions(): boolean {
    if (currentCredential() === null) return false;
    const before = data.sessions.length;
    data.sessions = data.sessions.filter((session) => session.credential !== NO_CREDENTIAL);
    return data.sessions.length !== before;
  }
  let flushTimer: NodeJS.Timeout | null = null;

  function persist(): void {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    const tmp = `${SESSIONS_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, SESSIONS_PATH);
  }

  /** Les horodatages d'activité changent à chaque requête : les écrire au fil
   *  de l'eau ferait un fichier réécrit des dizaines de fois par minute pour
   *  rien. On les groupe. */
  function persistSoon(): void {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      try {
        persist();
      } catch {
        // Une session non persistée se rejoue par une reconnexion : ça ne
        // justifie pas de faire tomber le serveur.
      }
    }, 10_000);
    flushTimer.unref();
  }

  function purge(): boolean {
    const now = Date.now();
    const sessionsBefore = data.sessions.length;
    const devicesBefore = data.devices.length;
    forgetUnownedSessions();
    data.sessions = data.sessions.filter((session) => {
      if (session.expiresAt <= now) return false;
      if (session.deviceId && session.lastSeenAt + idleTimeoutMs() <= now) return false;
      return true;
    });
    data.devices = data.devices.filter((device) => device.expiresAt > now);
    const deviceIds = new Set(data.devices.map((device) => device.id));
    data.sessions = data.sessions.filter((session) => !session.deviceId || deviceIds.has(session.deviceId));
    return data.sessions.length !== sessionsBefore || data.devices.length !== devicesBefore;
  }

  function findSession(token: string | undefined): SessionRecord | undefined {
    if (!token) return undefined;
    const tokenHash = hashToken(token);
    return data.sessions.find((session) => session.tokenHash === tokenHash);
  }

  function dropDevice(deviceId: string): void {
    data.devices = data.devices.filter((device) => device.id !== deviceId);
    data.sessions = data.sessions.filter((session) => session.deviceId !== deviceId);
  }

  purge();

  return {
    createSession(deviceId, options): string {
      purge();
      const token = randomBytes(32).toString("hex");
      const now = Date.now();
      data.sessions.push({
        tokenHash: hashToken(token),
        deviceId,
        createdAt: new Date(now).toISOString(),
        lastSeenAt: now,
        expiresAt: now + SESSION_TTL_MS,
        ...(options?.mustChangePassword ? { mustChangePassword: true } : {}),
        ...bindingFor(options),
      });
      persist();
      return token;
    },

    verifySession(token) {
      if (forgetUnownedSessions()) persist();
      const session = findSession(token);
      if (!session) return undefined;
      if (!boundToCurrent(session)) {
        data.sessions = data.sessions.filter((s) => s !== session);
        persist();
        return undefined;
      }
      const now = Date.now();
      if (session.expiresAt <= now) {
        purge();
        persist();
        return undefined;
      }
      if (session.deviceId && session.lastSeenAt + idleTimeoutMs() <= now) {
        purge();
        persist();
        return undefined;
      }
      session.lastSeenAt = now;
      const device = session.deviceId ? data.devices.find((d) => d.id === session.deviceId) : undefined;
      if (device) device.lastSeenAt = new Date(now).toISOString();
      persistSoon();
      return { deviceId: session.deviceId, mustChangePassword: session.mustChangePassword === true };
    },

    clearMustChangePassword(token): void {
      const session = findSession(token);
      if (!session) return;
      delete session.mustChangePassword;
      const current = currentCredential();
      if (current) session.credential = current;
      persist();
    },

    isLiveSession(token): boolean {
      if (forgetUnownedSessions()) persist();
      const session = findSession(token);
      if (!session) return false;
      if (!boundToCurrent(session)) return false;
      const now = Date.now();
      if (session.expiresAt <= now) return false;
      if (session.deviceId && session.lastSeenAt + idleTimeoutMs() <= now) return false;
      return true;
    },

    revokeSession(token): void {
      const session = findSession(token);
      if (!session) return;
      data.sessions = data.sessions.filter((s) => s !== session);
      persist();
    },

    revokeAllSessions(keepToken): void {
      const kept = keepToken ? findSession(keepToken) : undefined;
      data.sessions = kept ? [kept] : [];
      persist();
    },

    createDevice(label): string {
      purge();
      const token = randomBytes(32).toString("hex");
      const now = Date.now();
      data.devices.push({
        id: randomUUID(),
        tokenHash: hashToken(token),
        label,
        createdAt: new Date(now).toISOString(),
        lastSeenAt: new Date(now).toISOString(),
        expiresAt: now + DEVICE_TTL_MS,
        failedPins: 0,
        ...(currentCredential() ? { credential: currentCredential()! } : {}),
      });
      persist();
      return token;
    },

    verifyDevice(token) {
      if (!token) return undefined;
      const tokenHash = hashToken(token);
      const device = data.devices.find((d) => d.tokenHash === tokenHash);
      if (!device) return undefined;
      if (device.expiresAt <= Date.now() || !boundToCurrent(device)) {
        dropDevice(device.id);
        persist();
        return undefined;
      }
      return device;
    },

    registerPinFailure(deviceId): number {
      const device = data.devices.find((d) => d.id === deviceId);
      if (!device) return 0;
      device.failedPins += 1;
      const remaining = Math.max(0, PIN_MAX_ATTEMPTS - device.failedPins);
      if (remaining === 0) dropDevice(deviceId);
      persist();
      return remaining;
    },

    resetPinFailures(deviceId): void {
      const device = data.devices.find((d) => d.id === deviceId);
      if (!device || device.failedPins === 0) return;
      device.failedPins = 0;
      persist();
    },

    forgetDevice(token): void {
      const device = this.verifyDevice(token);
      if (!device) return;
      dropDevice(device.id);
      persist();
    },

    forgetAllDevices(keepSessionToken): void {
      const kept = findSession(keepSessionToken);
      data.devices = [];
      data.sessions = data.sessions.filter((session) => !session.deviceId || session === kept);
      if (kept) kept.deviceId = null;
      persist();
    },

    listDevices(currentToken): PublicDevice[] {
      const currentId = currentToken ? this.verifyDevice(currentToken)?.id : undefined;
      return data.devices
        .slice()
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
        .map((device) => ({
          id: device.id,
          label: device.label,
          createdAt: device.createdAt,
          lastSeenAt: device.lastSeenAt,
          current: device.id === currentId,
        }));
    },

    deviceCount(): number {
      return data.devices.length;
    },
  };
}
