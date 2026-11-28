/** Passwords, unlock code, sign-in. */
export default {
  "auth.password.rule.length": "At least {min} characters",
  "auth.password.rule.variety": "Lower case, upper case, digit, symbol — 3 out of 4 (not needed from {length} characters)",
  "auth.password.rule.common": "Does not contain a common password, nor “allkin”",
  "auth.password.rule.patterns": "Neither a sequence (“abcd”, “1234”) nor a character repeated 4 times",
  "auth.password.required": "Password required.",
  "auth.password.noOuterSpace": "The password must neither start nor end with a space.",
  "auth.password.tooLong": "The password must not exceed {max} characters.",
  "auth.password.refused": "Password refused — {reasons}.",
  "auth.pin.rule.digits": "Exactly {length} digits",
  "auth.pin.rule.common": "Not a well-known code (123456, 111111…)",
  "auth.pin.rule.patterns": "Neither a sequence, nor a digit repeated 3 times, nor a repeated pattern",
  "auth.pin.required": "Unlock code required.",
  "auth.pin.length": "The unlock code must be exactly {length} digits.",
  "auth.pin.predictable": "Unlock code too predictable — avoid sequences, repetitions and patterns (123456, 111111, 121212).",
} as const;
