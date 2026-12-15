/**
 * What a service is, for Allkin.
 *
 * A service is not a connector: it is **a credential and its rule of
 * injection**. Allkin knows nothing of Jellyfin nor of Telegram — it knows
 * how to set a secret in a header, a parameter or a path, and how to bound
 * the request to the service's host. Everything else is data, described here.
 *
 * That is what opens the application to any REST API without a line of code
 * per service: a folder `services/<id>/` in a repository, a `service.json`
 * of this shape, and the service exists everywhere — catalogue, form, probe
 * of the connection, tile. Allkin's own are the folders of the Allkin Hub
 * (services-repo.ts reads them); none is written in this folder any more.
 */

/**
 * Comment le service prouve son identité à chaque requête.
 *
 *   oauth2    un jeton porteur, obtenu par un flux OAuth2.
 *   api_key   un secret constant, posé dans un en-tête, un paramètre ou le
 *             chemin.
 *   session   un identifiant et un mot de passe échangés contre une preuve
 *             PÉRISSABLE — un cookie, ou un jeton porteur rendu dans le corps
 *             de la réponse — qu'il faut renouveler quand elle expire.
 *
 * Le troisième n'est pas une élégance : c'est le seul modèle qu'offrent la
 * plupart des applications auto-hébergées (qBittorrent, Proxmox, Deluge). Sans
 * lui, on ne pouvait s'y connecter qu'en s'appuyant sur une dérogation — le
 * « bypass pour localhost » — c'est-à-dire sur l'absence d'authentification.
 * Voir `sessionLogin`.
 */
export type ServiceAuthType = "oauth2" | "api_key" | "session" | "basic" | "none";

/**
 * `basic`: a login and a password sent on every request, as HTTP Basic
 * (`Authorization: Basic base64(user:password)`). The account of the service
 * itself, like a session — without any login step: Transmission, AdGuard
 * Home, Nextcloud with an application password. Nothing to renew, nothing
 * cached; the password leaves Allkin at each call, which is what the protocol
 * is.
 */

/**
 * `none`: the API asks for nothing — Wikipedia, Open-Meteo, Hacker News.
 * Nothing is injected; the connection only carries the address, the host
 * limit and the agent guide. The probe (`testPath`) still proves the API
 * answers before the service is saved.
 */

/**
 * Comment on obtient le jeton, pour un service OAuth2.
 *
 *   authorization_code   l'utilisateur autorise dans son navigateur, on
 *                        échange le code contre un jeton. C'est le flux des
 *                        services rendus « au nom de quelqu'un » (Google).
 *   client_credentials   il n'y a personne à qui demander : l'application
 *                        s'authentifie elle-même avec son identifiant et son
 *                        secret. C'est le flux des comptes de service, et le
 *                        seul qui ait du sens pour un agent qui travaille
 *                        sans surveillance (OVH, la plupart des API B2B).
 *
 * Absent = authorization_code, le comportement d'origine.
 */
export type OAuthGrant = "authorization_code" | "client_credentials";

/**
 * Où le secret se place dans la requête. Trois formes suffisent à couvrir la
 * quasi-totalité des API REST publiques.
 *
 *   header  `X-Emby-Token: <clé>`                      (Jellyfin, GitHub, Notion…)
 *   query   `?api_key=<clé>`                           (TMDB, Torznab, météo)
 *   path    l'URL de base porte `{secret}`,
 *           ex. `https://api.telegram.org/bot{secret}` (Telegram)
 *
 * Le gabarit `{secret}` est public : c'est le marqueur, jamais la valeur. La
 * substitution n'a lieu qu'au moment de l'appel, côté serveur.
 */
export type SecretPlacement = "header" | "query" | "path";

/**
 * API dont chaque requête doit être SIGNÉE, et pas seulement porter un secret.
 *
 * C'est l'exception au principe « poser un secret quelque part » : certaines
 * API veulent une empreinte calculée sur la requête entière — méthode, URL,
 * corps, horodatage — de sorte qu'un secret intercepté ne rejoue rien.
 *
 * Le nom désigne un algorithme que le CŒUR sait exécuter (voir signerRequete
 * dans services-store.ts), pas du code apporté par la définition : celle-ci se
 * contente de dire lequel, comme elle dit déjà où poser un secret. C'est ce qui
 * évite qu'un service ajouté demain arrive avec sa propre cryptographie.
 *
 *   ovh-v1   OVHcloud, méthode historique : trois secrets (application key,
 *            application secret, consumer key) et une signature SHA1. Elle
 *            reste la seule voie quand les comptes de service OAuth2 ne sont
 *            pas exploitables — leurs droits dépendent d'une politique IAM que
 *            l'interface d'OVH ne permet pas toujours de créer.
 */
export type RequestSigning = "ovh-v1";

/**
 * Appel que l'agent ne fait pas seul.
 *
 * Le droit « lecture seule » est un interrupteur : il ouvre ou ferme TOUTE
 * l'écriture. C'est trop grossier dès qu'une API mélange l'anodin et
 * l'irréversible — chez OVH, écrire un enregistrement DNS et payer un serveur
 * sont deux POST, et personne ne veut choisir entre les deux d'un seul clic.
 *
 * Un chemin déclaré ici est intercepté AVANT l'appel, par le hook commun
 * (validate-service-call-hook.ts). La définition dit lesquels ; c'est le cœur
 * qui applique — un service ne se garde jamais lui-même, sans quoi le service
 * suivant oublierait de le faire.
 */
export interface SensitivePath {
  /** Méthode visée, ou "*" pour toutes. */
  method: "*" | "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Motif de chemin, jokers `*` et `?` — même moteur que la liste blanche des
   *  commandes (command-whitelist.ts), ancré sur le chemin entier. */
  path: string;
  /**
   *   confirm  l'utilisateur valide dans le fil, comme pour une commande shell.
   *   deny     jamais, quel que soit le droit de l'agent. Pour ce qu'aucune
   *            validation ne devrait rattraper.
   *   allow    exception explicite : cet appel passe sans rien demander. Ne
   *            sert que placé AVANT une règle plus large qui l'englobe —
   *            « supprimer un panier » n'a rien de grave, alors que la règle
   *            « tout DELETE » qui le suit, si. Sans cette échappatoire, il
   *            faudrait énumérer tous les chemins dangereux au lieu de partir
   *            du large et d'y creuser des trous, ce qui laisse toujours
   *            passer ce qu'on a oublié.
   */
  action: "confirm" | "deny" | "allow";
  /** Ce que l'utilisateur lit dans la demande. Écris-le pour quelqu'un qui ne
   *  connaît pas l'API : « Payer une commande », et non le motif technique. */
  label: string;
  /** Ajoute une phrase à la demande de validation — la conséquence concrète,
   *  quand elle ne se devine pas du libellé. */
  warning?: string;
}

/**
 * Une boîte mail plutôt qu'une API HTTP : IMAP pour lire, SMTP pour envoyer.
 *
 * C'est la seconde exception au principe « un secret posé dans une requête
 * HTTP », après la signature. Là encore la définition DÉCLARE et le cœur
 * exécute (mail-transport.ts) : aucun service n'apporte son propre client
 * mail. L'agent, lui, ne voit pas la différence — il appelle des chemins
 * (`/mailboxes`, `/send`) avec le même outil que pour n'importe quelle API.
 *
 * L'hôte vient de l'URL de base de la connexion (`imaps://ssl0.ovh.net`), le
 * même pour les deux protocoles. Les identifiants sont ceux d'une session :
 * `clientId` l'adresse, `clientSecret` le mot de passe.
 */
export interface MailTransport {
  /** IMAP, TLS d'emblée. Presque toujours 993. */
  imapPort: number;
  /** 465 = TLS d'emblée ; tout autre port = STARTTLS, exigé. */
  smtpPort: number;
}

/**
 * A machine reached over SSH rather than an HTTP API (2026-10-29): the third
 * exception, after signing and mail. The definition declares, the core runs
 * (ssh-transport.ts), and the agent does not call `call_external_service` on
 * it: it has tools of its own (ssh-tool.ts) — a command, a file read, a file
 * written —, each approved like a command of the machine
 * (validate-ssh-hook.ts).
 *
 * The host and port come from the connection's address (`ssh://host:22`),
 * the account from `clientId`, the password from `clientSecret` and the
 * private key from `apiKey`: one of the two at least. The host's key is
 * pinned at the first successful test (`ServiceConnection.hostKey`), and a
 * host that shows another one is refused until the user trusts it again.
 */
export interface SshTransport {
  /** The port when the address names none. Almost always 22. */
  port: number;
}

/**
 * Definition of a service: one file, `services/<id>/service.json` in a
 * repository, read by parseServiceDefinition (services-repo.ts).
 *
 * TEXTS READ BY THE USER ARE GETTERS. A definition is an object built when
 * its catalogue is read, while the language can change afterwards: `label`,
 * `description`, the labels of scopes and form fields, the `label` and
 * `warning` of sensitive paths are written in English in the file and in the
 * other languages under its `locales`; the parser turns each translated text
 * into a getter that follows the reader's language. Brand names stay plain
 * strings. `agentGuide` is written for the model and is not translated.
 * Never keep a copy of a definition made with a spread: it would freeze the
 * texts in the language of that moment.
 */
/**
 * Where the catalogue files the service. One heading per category, in this
 * order; "generic" closes the list.
 */
export type ServiceCategory = "ai" | "dev" | "cloud" | "office" | "messaging" | "media" | "home" | "data" | "finance" | "marketing" | "generic";

export interface ServiceDefinition {
  label: string;
  authType: ServiceAuthType;
  category: ServiceCategory;

  /* ---- Adresse ---- */
  /** Racine de l'API. Absente quand needsBaseUrl est vrai. */
  apiBaseUrl?: string;
  /** Vrai quand l'adresse dépend de l'installation (service auto-hébergé) : le
   *  formulaire la réclame au lieu de la pré-remplir. */
  needsBaseUrl?: boolean;
  /**
   * Quand l'adresse ne varie que par UN identifiant (un numéro de compte), le
   * formulaire demande cet identifiant plutôt qu'une URL entière, et construit
   * l'adresse en remplaçant `{value}` dans `template`. Personne ne sait
   * recopier `https://api.cloudflare.com/client/v4/accounts/<id>/ai` sans
   * faute ; tout le monde sait coller un identifiant.
   *
   * Va avec `needsBaseUrl` : c'est toujours l'URL de base qui est enregistrée.
   */
  baseUrlTemplate?: {
    template: string;
    /** Titre du champ (« Account ID »). */
    label: string;
    note?: string;
    placeholder?: string;
    /** Forme attendue de l'identifiant, vérifiée par le navigateur. */
    pattern?: string;
  };
  /**
   * Hôtes supplémentaires que l'agent peut atteindre par ce service, en plus
   * de celui d'`apiBaseUrl`.
   *
   * Beaucoup d'API répondent par une URL vers un AUTRE domaine : OVH rend le
   * PDF d'une facture sur www.ovh.com, pas sur eu.api.ovh.com. Sans cette
   * liste, l'agent obtient l'adresse et ne peut rien en faire — l'appel est
   * refusé pour sortie d'hôte, et c'est le bon comportement par défaut.
   *
   * DEUX GARANTIES, qui font que ce n'est pas un trou dans la muraille :
   *   · la liste vient de la DÉFINITION, jamais de l'agent : il ne peut pas
   *     désigner lui-même un hôte, seulement en utiliser un déjà prévu ;
   *   · aucun secret n'y est injecté. Ces URL portent leur propre autorisation
   *     (une signature dans les paramètres), et y envoyer la clé du service
   *     serait la donner à un tiers.
   */
  extraHosts?: string[];

  /** Boîte mail : voir MailTransport. Quand il est là, aucun appel ne part en
   *  HTTP — ni `sessionLogin`, ni placement de secret ne s'appliquent. */
  mail?: MailTransport;

  /** A machine over SSH: see SshTransport. When it is there, nothing goes out
   *  over HTTP and `call_external_service` refuses the service. */
  ssh?: SshTransport;

  /** A Home Assistant installation: beside its REST API, called like any
   *  other, the agent gets the tools of its WebSocket API (ha-tool.ts) — the
   *  registries, the dashboards, the pairing, the events. The marker is all
   *  there is to declare: the address and the token are the connection's. */
  homeAssistant?: true;

  /**
   * A Gmail mailbox (2026-11-30): the API is called like any other, and the
   * core adds what a model cannot do by hand (gmail-api.ts) — a message
   * written as fields (`to`, `subject`, `text`, `attachments`) is composed
   * and sent or left as a draft, a message read comes back decoded, an
   * attachment is saved as a file — and watches the inbox for the actions
   * that wait for a mail. The marker is all there is to declare.
   */
  gmail?: true;

  /**
   * The account this service may be connected through (2026-11-30): the id of
   * another definition — `"google"` for Gmail, Calendar, Drive… — whose
   * connection holds the OAuth client and the tokens. A connection made that
   * way keeps no credentials of its own (`ServiceConnection.accountId`): it
   * borrows the account's token on each call, bounded to its own address as
   * ever. The user signs in once, ticks the products, and still grants each
   * one to an agent separately.
   *
   * Read from Allkin's own catalogue only (services-repo.ts): a definition
   * that names an account receives that account's token.
   */
  account?: string;

  /**
   * Where a call that carries a file goes (`body_file` of the call tool):
   * the root of the API's upload endpoints, on the same host as `apiBaseUrl`
   * — Drive's is `https://www.googleapis.com/upload/drive/v3`. The agent
   * gives the same path as for the metadata call; the file's bytes make it
   * an upload.
   */
  uploadBaseUrl?: string;

  /* ---- Secret ---- */
  secretPlacement?: SecretPlacement;
  /** Signature par requête. Voir RequestSigning. Quand elle est là, elle
   *  remplace entièrement le placement du secret. */
  requestSigning?: RequestSigning;

  /**
   * Forme du corps des requêtes qui en portent un. Défaut : `"json"`.
   *
   * `"form"` (application/x-www-form-urlencoded) n'est pas une préférence de
   * style : beaucoup d'API maison ne savent lire QUE ça. qBittorrent ignore
   * purement et simplement un corps JSON — la requête part, répond 200, et ne
   * fait rien. Un agent n'a alors aucun moyen de comprendre ce qui cloche, et
   * aucune consigne de prompt ne le sauverait : il écrit du JSON parce que
   * c'est ce que l'outil sait envoyer.
   *
   * L'agent continue donc d'écrire un objet JSON — c'est ce qu'un modèle fait
   * naturellement — et Allkin le convertit ici. Le code garantit la forme, le
   * prompt n'a rien à en dire.
   */
  bodyFormat?: "json" | "form";

  /**
   * Forme des RÉPONSES. Défaut : `"json"`.
   *
   * `"xml"` fait convertir la réponse en objet avant de la rendre à l'agent
   * (voir xmlVersObjet). Ce n'est pas une commodité de lecture : c'est ce qui
   * remet `extract` en service. Sans lui, une recherche Torznab de vingt-cinq
   * résultats fait 20 000 caractères, dépasse le seuil, part dans un fichier —
   * et l'agent doit fouiller du XML au grep pour retrouver vingt-cinq titres.
   */
  responseFormat?: "json" | "xml";

  /**
   * Forme des CHEMINS que l'agent donne. Défaut : `"path"`.
   *
   * `"query"` décrit les API dont l'URL de base EST l'endpoint et où seuls les
   * paramètres varient — Torznab. Le réflexe d'un agent est d'écrire `/` et de
   * mettre ses paramètres à côté ; ça produit une autre adresse, et un 404 muet
   * qui ne lui apprend rien. La déclaration permet de le corriger avant l'appel
   * plutôt qu'après.
   */
  pathStyle?: "path" | "query";

  /**
   * Comment ouvrir une session, pour `authType: "session"`.
   *
   * Le couple identifiant/mot de passe est envoyé une fois au `path`, et le
   * service répond par une preuve qu'on rejoue ensuite sur chaque appel. Deux
   * formes, selon le service — c'est tout ce qui les distingue :
   *
   *   `cookieName`   la preuve arrive dans un `Set-Cookie` et repart en
   *                  `Cookie: nom=valeur`.                    (qBittorrent)
   *   `tokenField`   elle arrive dans le JSON de la réponse et repart en
   *                  `Authorization: Bearer …`.       (Nginx Proxy Manager)
   *
   * Elle se périme dans les deux cas : `expiresField` quand le service annonce
   * la date, `ttlSeconds` sinon. Le renouvellement passe par la même mécanique
   * de cache que les jetons OAuth2 — l'agent ne s'aperçoit de rien.
   *
   * Le mot de passe, lui, ne quitte jamais Allkin : il ne sert qu'ici, et c'est
   * cette preuve — révocable, périssable — qui voyage ensuite.
   */
  sessionLogin?: {
    /** Chemin de connexion, relatif à l'URL de base (ex: "/auth/login"). */
    path: string;
    /** Noms des deux champs du formulaire (ex: "username", "password"). */
    userField: string;
    passField: string;
    /**
     * The whole body of the login request, when the service wants more than
     * two fields: a JSON-RPC envelope, for instance (Deluge:
     * `{"method":"auth.login","params":["{password}"],"id":1}`). `{user}` and
     * `{password}` are replaced, JSON-escaped; `userField`/`passField` are
     * then ignored, and the body goes as JSON.
     */
    bodyTemplate?: string;
    /**
     * Forme du corps de la requête de CONNEXION. Défaut : `"form"`.
     *
     * Rien à voir avec le `bodyFormat` du service, qui décrit les appels que
     * l'agent fera ensuite : un service peut parfaitement ouvrir sa session en
     * JSON et n'accepter que de l'urlencodé après, ou l'inverse. Nginx Proxy
     * Manager documente `/tokens` en JSON — il tolère aussi un formulaire, mais
     * on envoie ce que le contrat annonce, pas ce qui passe par accident.
     */
    bodyFormat?: "form" | "json";
    /**
     * De quoi RECONNAÎTRE le cookie de session parmi ceux que le service pose.
     * C'est un fragment, pas un nom exact : qBittorrent 4 nommait le sien
     * « SID », qBittorrent 5 le nomme « QBT_SID_8080 » — le port y figure, donc
     * le nom exact dépend de l'installation. Chercher « SID » reconnaît les
     * deux, et c'est le nom réellement reçu qui sera rejoué.
     *
     * Exclusif de `tokenField` : un service rend l'un ou l'autre.
     */
    cookieName?: string;
    /**
     * Champ du JSON de réponse qui porte le jeton, pour les services qui le
     * rendent dans le CORPS plutôt que dans un `Set-Cookie`. Il est alors
     * rejoué en `Authorization: Bearer …`.
     *
     * C'est le modèle de Nginx Proxy Manager : `POST /tokens` contre
     * `{ "token": "eyJ…", "expires": "…" }`. Ça ressemble à OAuth2 sans en
     * être — ni `grant_type`, ni `access_token`, ni `expires_in` — et le faire
     * passer pour tel aurait demandé un serveur d'autorisation qui n'existe
     * pas. C'est bien un échange identifiants → jeton périssable, donc une
     * session ; seuls le transport et le format de la réponse changent.
     */
    tokenField?: string;
    /**
     * Where the token is replayed. Default: `Authorization: Bearer …`. A
     * header name here replaces it: Pi-hole wants its session id in
     * `X-FTL-SID`. `tokenField` may be a dotted path when the token is nested
     * (`session.sid`).
     */
    tokenHeader?: string;
    /** Champ du JSON de réponse qui porte la date d'expiration, en ISO. Quand
     *  le service la dit, on la croit : elle vaut mieux qu'une durée supposée.
     *  Ignoré si le service rend un cookie. */
    expiresField?: string;
    /** Durée de validité supposée, quand le service ne la dit pas. Défaut : 1800 s. */
    ttlSeconds?: number;
    /** Réponse en 200 qui signale pourtant un échec — qBittorrent répond
     *  « Fails. » avec un code 200 quand le mot de passe est faux. */
    failureBody?: string;
    /** Libellés des deux champs dans le formulaire, quand « identifiant » et
     *  « mot de passe » ne sont pas les mots du service. */
    userLabel?: string;
    passLabel?: string;
  };
  /**
   * A per-session anti-forgery token the API hands out itself, to be sent
   * back in a header on every call. Transmission answers 409 with
   * `X-Transmission-Session-Id` and expects it afterwards. Allkin asks once
   * (a POST to `path`), keeps the value a while, and sets the header; the
   * agent never sees the dance.
   */
  csrf?: { header: string; path: string; status?: number };
  /** Nom de l'en-tête ou du paramètre. Défaut : "Authorization". */
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  /** Ce qui suit le secret — les formats entre guillemets en ont besoin. */
  apiKeySuffix?: string;
  /** En-têtes constants exigés par l'API, indépendants du secret. */
  extraHeaders?: Record<string, string>;

  /* ---- OAuth2 ---- */
  /** Voir OAuthGrant. Absent = authorization_code. Un service en
   *  client_credentials n'a pas d'authorizeUrl : il n'y a rien à autoriser. */
  oauthGrant?: OAuthGrant;
  /**
   * How the client proves itself to the token endpoint. Default: `"body"`,
   * client_id and client_secret as form fields. `"basic"`: an HTTP Basic
   * header instead — what Reddit demands, and what RFC 6749 recommends.
   */
  tokenClientAuth?: "body" | "basic";
  /**
   * The grant_type sent to the token endpoint, for a service account whose
   * server names it otherwise. Default: "client_credentials". Zoom's
   * server-to-server apps want "account_credentials".
   */
  tokenGrantType?: string;
  /**
   * A third value the token request carries, next to the client id and
   * secret: Zoom's account id. The form shows it as an extra field (stored
   * in `apiKey`), and the token request sends it as `param`.
   */
  oauthAccountField?: { param: string; label: string; note?: string };
  authorizeUrl?: string;
  tokenUrl?: string;
  commonScopes?: { value: string; label: string }[];
  /** Scopes every connection asks, whatever is ticked: what identifies the
   *  account (`openid`, `email`). */
  baseScopes?: string[];

  /* ---- Vérification ---- */
  /** Requête inoffensive qui prouve que la connexion marche. Absente = on ne
   *  peut que joindre l'hôte, sans vérifier la clé.
   *
   *  La chaîne vide est une valeur légitime, et différente de l'absence : elle
   *  désigne l'URL de base elle-même, pour les API sans chemin (Torznab) dont
   *  seuls les paramètres varient. C'est `testQuery` qui porte alors la
   *  requête. */
  testPath?: string;
  testQuery?: Record<string, string>;
  /** When the API only answers to POST (an RPC endpoint): the method and the
   *  JSON body of the probe. Default: a GET without body. */
  testMethod?: "GET" | "POST";
  testBody?: string;
  /**
   * Fragment que la réponse de référence DOIT contenir pour valoir preuve.
   *
   * Un code 200 ne prouve rien quand le service est un site web : une URL de
   * base incomplète tombe sur la page d'accueil, qui répond 200 avec du HTML.
   * La sonde annonçait alors « Connexion vérifiée » pendant que l'agent
   * recevait la page du site au lieu de l'API — l'échec ne se voyait qu'au
   * premier appel, c'est-à-dire là où on ne le cherche plus.
   *
   * Un fragment suffit, et il vaut mieux qu'un type MIME : « <caps » prouve que
   * c'est bien Torznab au bout du fil, là où « application/xml » ne prouverait
   * que du XML.
   */
  testExpect?: string;
  /** Essai qui produit un effet visible. Une sonde en lecture prouve que la clé
   *  est valide, pas que le message arrive quelque part : pour un service
   *  d'envoi, seul un envoi réel le dit. */
  liveTest?: { path: string; method: string; params: Record<string, string>; label: string };

  /* ---- Garde-fou ---- */
  /** Appels qui demandent une validation humaine, ou qui sont interdits. Voir
   *  SensitivePath : c'est le grain fin que le droit « lecture seule » n'a pas. */
  sensitivePaths?: SensitivePath[];
  /** Paramètre que l'utilisateur fixe une fois et qu'Allkin impose à CHAQUE
   *  appel, en écrasant ce que l'agent aurait mis. C'est ce qui transforme une
   *  clé de bot — qui peut écrire à n'importe quelle conversation — en un canal
   *  vers une seule destination. */
  pinnedParam?: { name: string; label: string; hint?: string; required?: boolean };

  /* ---- Présentation ---- */
  /**
   * Pictogramme et teinte de la vignette : un service ajouté apporte les
   * siens, l'interface n'a rien à savoir de lui.
   *
   * Trois formes, par ordre de préférence à l'affichage :
   *
   *   `logo`  la marque officielle du service, en tracé PLEIN sur une grille
   *           24×24 (le format des Simple Icons). Un logo dit « ce produit-là,
   *           exactement » — c'est ce qu'on reconnaît sans lire.
   *   `glyph` un pictogramme au TRAIT, même grille, pour ce qui n'a pas de
   *           marque : un protocole, une API quelconque. Le trait est la
   *           langue graphique du reste d'Allkin, la distinction est donc
   *           lisible : plein = un produit, trait = une catégorie.
   *   `icon`  un emoji, dernier recours pour un préréglage ajouté à la va-vite.
   *
   * Le tracé est stocké nu (l'attribut `d` seul) et le navigateur construit le
   * <path> autour : aucun balisage ne transite, donc rien à assainir.
   */
  logo?: string;
  glyph?: string;
  icon?: string;
  color?: string;
  /**
   * Teinte de repli sur fond sombre. À ne poser que pour les marques dont la
   * couleur officielle meurt sur le thème sombre — un logo presque noir
   * (GitHub, Notion) ou un bleu très profond (OVH). Les autres n'en ont pas
   * besoin : leur couleur de marque tient sur les deux fonds.
   */
  colorDark?: string;
  /** Une ligne, sous le nom, dans le choix du service. */
  description?: string;
  /* L'aide à l'utilisateur n'est PAS un champ de cet objet : c'est un
     `README.md` posé à côté de ce fichier, dans le dossier du service.
     `README-FR.md`, `-ES.md`, `-DE.md` pour les traductions, `README.md` pour
     le repli. L'onglet « Aide » de la page du service l'affiche en Markdown,
     images comprises (les images du même dossier, et rien d'autre).

     Pourquoi dehors : une chaîne de caractères dans un objet TypeScript ne
     supporte ni titre, ni tableau, ni capture d'écran, et se relit mal. Une
     aide qui explique où cliquer dans le manager d'OVH a besoin des trois. */
  /**
   * Mode d'emploi de l'API, injecté dans le prompt des agents qui ont ce
   * service. Destiné à l'AGENT, contrairement à `hint`.
   *
   * Une note condensée, pas une documentation : les cinq à dix appels qui
   * couvrent l'usage réel, la forme du corps, le piège à éviter. Coller une
   * documentation entière coûterait des milliers de tokens à chaque session
   * pour un agent qui n'en utilisera qu'un endpoint — on écrit donc ce qui
   * sert, et on donne `docUrl` pour le reste.
   *
   * Quand l'API sait se décrire elle-même (`?t=caps`, `/api/services`), dis-le
   * ici : une réponse du serveur vaut mieux qu'une note générique, parce
   * qu'elle reflète l'installation de l'utilisateur.
   */
  agentGuide?: string;
  /** Documentation de référence. Ne sert qu'aux agents ayant l'accès web, pour
   *  les cas que la note ne couvre pas — quelques tokens, contre des milliers
   *  pour la doc elle-même. */
  docUrl?: string;
  /** Définition générique : le formulaire montre alors les réglages fins
   *  (placement du secret, en-tête, préfixe, suffixe). Pour tous les autres ces
   *  valeurs sont connues — les demander serait du bruit. */
  advanced?: boolean;
}
