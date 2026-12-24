import { useSyncExternalStore } from 'react';

/** Reads a message aloud with the voice of this device. */

let speaking: string | null = null;
const listeners = new Set<() => void>();

function setSpeaking(id: string | null): void {
  speaking = id;
  for (const listener of listeners) listener();
}

export const canSpeak = (): boolean => 'speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function';

/** Markdown sounds terrible when it is read out loud. */
function toSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*\|?\s*$/gm, '')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, '')
    .replace(/[*_~|]+/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

/** Long texts make some browsers stop halfway, so they are read sentence by sentence. */
function parts(text: string): string[] {
  const result: string[] = [];
  let current = '';
  for (const sentence of text.split(/(?<=[.!?。！？])\s+|\n+/)) {
    if (current && current.length + sentence.length > 200) {
      result.push(current);
      current = '';
    }
    current += (current ? ' ' : '') + sentence;
  }
  if (current.trim()) result.push(current);
  return result;
}

export function speak(id: string, markdown: string): void {
  stopSpeaking();
  const pieces = parts(toSpeech(markdown));
  if (!pieces.length) return;
  setSpeaking(id);
  for (const [i, piece] of pieces.entries()) {
    const utterance = new SpeechSynthesisUtterance(piece);
    if (i === pieces.length - 1) utterance.onend = () => speaking === id && setSpeaking(null);
    utterance.onerror = () => speaking === id && setSpeaking(null);
    speechSynthesis.speak(utterance);
  }
}

export function stopSpeaking(): void {
  if (!speaking) return;
  setSpeaking(null);
  speechSynthesis.cancel();
}

export function useSpeaking(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => speaking,
  );
}
