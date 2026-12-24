import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { create } from 'zustand';

/** Menus, questions and short messages that appear on top of everything else. */

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  danger?: boolean;
  onSelect: () => void;
}

export interface MenuRequest {
  items: MenuItem[];
  /** Shown above the items, for example a row of reactions. */
  header?: ReactNode;
  /** Where to open it. On touch screens it always slides up from the bottom. */
  at: { x: number; y: number };
}

export interface Question {
  title: string;
  text?: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  answer: (yes: boolean) => void;
}

export interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}

interface Overlays {
  menu: MenuRequest | null;
  question: Question | null;
  toast: Toast | null;
  /** A larger window, such as the picture viewer. */
  dialog: ReactNode | null;
}

export const useOverlays = create<Overlays>(() => ({ menu: null, question: null, toast: null, dialog: null }));

const { setState: set, getState: get } = useOverlays;

export function openMenu(items: MenuItem[], at: { x: number; y: number }, header?: ReactNode): void {
  set({ menu: { items, at, header } });
}

export function closeMenu(): void {
  set({ menu: null });
}

export function ask(question: Omit<Question, 'answer'>): Promise<boolean> {
  get().question?.answer(false);
  return new Promise((resolve) => {
    set({
      question: {
        ...question,
        answer: (yes) => {
          set({ question: null });
          resolve(yes);
        },
      },
    });
  });
}

let toasts = 0;

export function toast(text: string, action?: Toast['action']): void {
  set({ toast: { id: ++toasts, text, action } });
}

export function closeToast(id: number): void {
  if (get().toast?.id === id) set({ toast: null });
}

export function openDialog(dialog: ReactNode): void {
  set({ dialog });
}

export function closeDialog(): void {
  set({ dialog: null });
}
