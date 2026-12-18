// The API's own limits (PASSWORD_TOO_SHORT, PASSWORD_TOO_LONG), checked before a form is sent.
export const validPassword = (value: string) => value.length >= 8 && value.length <= 128
