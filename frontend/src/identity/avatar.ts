type AvatarColor = { background: string; foreground: string };

const lightColors: AvatarColor[] = [
  { background: '#dce9fc', foreground: '#234b7c' },
  { background: '#dceee7', foreground: '#245d48' },
  { background: '#eee1f6', foreground: '#68407f' },
  { background: '#fae4da', foreground: '#813f2c' },
  { background: '#d9eef1', foreground: '#245b65' },
  { background: '#f5e6ba', foreground: '#6c511e' },
  { background: '#f7dfe7', foreground: '#7a3650' },
  { background: '#e4e5f7', foreground: '#4d4f87' },
];
const darkColors: AvatarColor[] = [
  { background: '#2c4568', foreground: '#c5dcff' },
  { background: '#294e43', foreground: '#b9e8d4' },
  { background: '#4c375e', foreground: '#e4c9f7' },
  { background: '#603d32', foreground: '#ffd4bf' },
  { background: '#284b54', foreground: '#bce5ed' },
  { background: '#584a29', foreground: '#f5dfa4' },
  { background: '#5d3446', foreground: '#fac8db' },
  { background: '#3c3f65', foreground: '#d5d6ff' },
];

function nameColorIndex(name: string) {
  let hash = 0;
  for (const character of name.trim().normalize('NFC')) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) >>> 0;
  return hash % lightColors.length;
}

export function lightAvatarColor(name: string): AvatarColor {
  return lightColors[nameColorIndex(name)];
}

export function darkAvatarColor(name: string): AvatarColor {
  return darkColors[nameColorIndex(name)];
}

export function avatarText(name: string) {
  const normalized = name.trim().normalize('NFC');
  if (!normalized) return '?';
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const characters = Array.from(segmenter.segment(normalized), value => value.segment);
  const han = characters.find(character => /\p{Script=Han}/u.test(character));
  if (han) return han;
  const capitals = characters.filter(character => /\p{Lu}/u.test(character)).join('');
  return capitals || characters[0].toLocaleUpperCase();
}
