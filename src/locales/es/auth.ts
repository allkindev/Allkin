import type en from "../en/auth.js";

const es: Record<keyof typeof en, string> = {
  "auth.password.rule.length": "Al menos {min} caracteres",
  "auth.password.rule.variety": "Minúscula, mayúscula, cifra, símbolo: 3 de 4 (innecesario a partir de {length} caracteres)",
  "auth.password.rule.common": "No contiene una contraseña habitual ni «allkin»",
  "auth.password.rule.patterns": "Ni secuencia («abcd», «1234») ni carácter repetido 4 veces",
  "auth.password.required": "Contraseña obligatoria.",
  "auth.password.noOuterSpace": "La contraseña no debe empezar ni terminar con un espacio.",
  "auth.password.tooLong": "La contraseña no debe superar los {max} caracteres.",
  "auth.password.refused": "Contraseña rechazada: {reasons}.",
  "auth.pin.rule.digits": "Exactamente {length} cifras",
  "auth.pin.rule.common": "No es un código demasiado conocido (123456, 111111…)",
  "auth.pin.rule.patterns": "Ni secuencia, ni cifra repetida 3 veces, ni patrón repetido",
  "auth.pin.required": "Código de desbloqueo obligatorio.",
  "auth.pin.length": "El código de desbloqueo debe tener exactamente {length} cifras.",
  "auth.pin.predictable": "Código de desbloqueo demasiado previsible: evita las secuencias, las repeticiones y los patrones (123456, 111111, 121212).",
};
export default es;
