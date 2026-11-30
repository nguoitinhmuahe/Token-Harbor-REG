"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";

type Tone = "ok" | "bad";
interface Toast {
  id: number;
  text: string;
  tone: Tone;
}

const ToastContext = createContext<(text: string, bad?: boolean) => void>(
  () => {},
);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);

  const push = useCallback((text: string, bad = false) => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev.slice(-3), { id, text, tone: bad ? "bad" : "ok" }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 3500);
  }, []);

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-72 flex-col gap-2">
        {items.map((item) => (
          <div
            key={item.id}
            className={
              item.tone === "bad"
                ? "flex items-start gap-2 rounded-lg border border-bad/30 bg-[#1b0f12] px-3 py-2 text-[12px] text-bad shadow-lg"
                : "flex items-start gap-2 rounded-lg border border-ok/30 bg-[#0c1a14] px-3 py-2 text-[12px] text-ok shadow-lg"
            }
          >
            {item.tone === "bad" ? (
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            ) : (
              <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
            )}
            <span className="break-words">{item.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
