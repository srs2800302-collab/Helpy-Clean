// Deterministic script classification for the controlled TH/RU/EN manual
// acceptance corpus only. Not a general-purpose language recognizer.
export async function detectManualLanguage(original) {
  const languages = new Set();
  for (const letter of original.match(/\p{L}/gu) ?? []) {
    if (/^[А-Яа-яЁё]$/u.test(letter)) languages.add('ru');
    else if (/^\p{Script=Thai}$/u.test(letter)) languages.add('th');
    else if (/^[A-Za-z]$/u.test(letter)) languages.add('en');
    else return { ok: true, value: { language: 'und', reliable: false } };
    if (languages.size > 1) return { ok: true, value: { language: 'und', reliable: false } };
  }
  const [language] = languages;
  return { ok: true, value: { language: language ?? 'und', reliable: language !== undefined } };
}
