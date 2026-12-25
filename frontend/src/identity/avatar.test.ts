import { describe, expect, it } from 'vitest';
import { avatarText, darkAvatarColor, lightAvatarColor } from './avatar';

const luminance = (hex: string) => {
  const channels = hex.slice(1).match(/../g)!.map(value => parseInt(value, 16) / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
};

describe('identity avatars', () => {
  it('uses the first Han grapheme and every case-sensitive capital letter', () => {
    expect(avatarText(' 张三 ')).toBe('张');
    expect(avatarText('王小明')).toBe('王');
    expect(avatarText('RockeyDon')).toBe('RD');
    expect(avatarText('John Smith')).toBe('JS');
    expect(avatarText('ROCKEY')).toBe('ROCKEY');
    expect(avatarText('张\u{E0100}三')).toBe('张\u{E0100}');
    expect(avatarText('Ada Lovelace')).toBe('AL');
    expect(avatarText('émile Étienne')).toBe('É');
  });

  it('keeps Unicode graphemes intact for lowercase and emoji fallbacks', () => {
    expect(avatarText('alice')).toBe('A');
    expect(avatarText('alice bob')).toBe('A');
    expect(avatarText('e\u0301mile')).toBe('É');
    expect(avatarText('👩🏽‍💻')).toBe('👩🏽‍💻');
    expect(avatarText('  ')).toBe('?');
  });

  it('deterministically selects separate readable light and dark colors', () => {
    const light = new Set<string>();
    const dark = new Set<string>();
    for (let index = 0; index < 100; index++) {
      const name = `User ${index}`;
      expect(lightAvatarColor(name)).toEqual(lightAvatarColor(name));
      expect(darkAvatarColor(name)).toEqual(darkAvatarColor(name));
      expect(lightAvatarColor(name)).not.toEqual(darkAvatarColor(name));
      for (const [color, backgrounds] of [[lightAvatarColor(name), light], [darkAvatarColor(name), dark]] as const) {
        backgrounds.add(color.background);
        const values = [luminance(color.background), luminance(color.foreground)].sort((a, b) => a - b);
        expect((values[1] + .05) / (values[0] + .05)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(light.size).toBe(8);
    expect(dark.size).toBe(8);
    expect(lightAvatarColor(' e\u0301mile ')).toEqual(lightAvatarColor('émile'));
  });
});
