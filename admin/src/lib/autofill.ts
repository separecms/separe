// TES-442: credential forms (backup targets, email providers, AI keys, S3) must never receive the Studio sign-in.
// Browsers and password managers fill a saved email and password into any text field followed by a password field:
// "Access key ID" + "Secret access key" looked like a login form. Spread noAutofill(secret) on such inputs.
//
//   identifiers (access key ID, user name): autocomplete=off
//   secrets: autocomplete=new-password (browsers never fill a saved password into it; "off" is ignored on password fields)
//   data-1p-ignore, data-lpignore, data-form-type=other: 1Password, LastPass and Dashlane skip the field
export const noAutofill = (secret: boolean) => ({
  autoComplete: secret ? 'new-password' : 'off',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-form-type': 'other',
  spellCheck: false,
}) as const
