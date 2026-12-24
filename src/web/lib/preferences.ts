import { create } from 'zustand';

/** Choices that belong to one device, not to your account. */
export interface Preferences {
  theme: 'system' | 'light' | 'dark';
  textSize: 'small' | 'normal' | 'large';
  enterSends: boolean;
  wallpaper: boolean;
  sounds: boolean;
  notifications: boolean;
}

const KEY = 'parley-preferences';
const DEFAULTS: Preferences = {
  theme: 'system',
  textSize: 'normal',
  enterSends: true,
  wallpaper: true,
  sounds: true,
  notifications: false,
};

export function readJson<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(key);
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows can refuse this. The app works without it.
  }
}

export const usePreferences = create<Preferences>(() => ({ ...DEFAULTS, ...readJson<Partial<Preferences>>(KEY, {}) }));

export function setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  usePreferences.setState({ [key]: value } as Pick<Preferences, K>);
}

const darkScreen = matchMedia('(prefers-color-scheme: dark)');

function apply(preferences: Preferences): void {
  const root = document.documentElement;
  const dark = preferences.theme === 'dark' || (preferences.theme === 'system' && darkScreen.matches);
  root.dataset['theme'] = dark ? 'dark' : 'light';
  root.dataset['text'] = preferences.textSize;
  root.dataset['wallpaper'] = preferences.wallpaper ? 'on' : 'off';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#161717' : '#ffffff');
}

usePreferences.subscribe((preferences) => {
  writeJson(KEY, preferences);
  apply(preferences);
});
darkScreen.addEventListener('change', () => apply(usePreferences.getState()));
apply(usePreferences.getState());
