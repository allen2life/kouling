export const CODE_LANGS = [
  { value: 'cpp', label: 'C / C++' },
  { value: 'python', label: 'Python' },
  { value: 'js', label: 'JavaScript' },
  { value: 'ts', label: 'TypeScript' },
  { value: 'java', label: 'Java' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'json', label: 'JSON' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'plain', label: '纯文本' },
] as const;

export function getCodeLangLabel(lang?: string): string {
  const key = lang || 'plain';
  const found = CODE_LANGS.find((l) => l.value === key);
  return found ? found.label : key;
}
