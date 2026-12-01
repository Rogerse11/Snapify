import { create } from 'zustand';
import type { IntegrityReport } from '../services/recovery';

/** Transient app-level UI state. Nothing here is user data. */
interface AppState {
  integrity: IntegrityReport | null;
  setIntegrity: (r: IntegrityReport | null) => void;
  toast: { id: number; text: string; tone: 'info' | 'error' | 'success' } | null;
  showToast: (text: string, tone?: 'info' | 'error' | 'success') => void;
  clearToast: () => void;
}

let toastId = 0;
export const useAppState = create<AppState>((set) => ({
  integrity: null,
  setIntegrity: (integrity) => set({ integrity }),
  toast: null,
  showToast: (text, tone = 'info') => set({ toast: { id: ++toastId, text, tone } }),
  clearToast: () => set({ toast: null }),
}));
