"use client";

import { useEffect, useRef } from "react";

/**
 * Polls `callback` at `intervalMs` while the tab is visible, pausing when hidden
 * and firing an immediate catch-up tick when the tab returns to visibility.
 */
export function useVisibilityPoll(callback: () => void | Promise<void>, intervalMs: number, enabled = true): void {
  const saved = useRef(callback);

  useEffect(() => {
    saved.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timer || document.visibilityState === "hidden") return;
      timer = setInterval(() => {
        if (document.visibilityState !== "hidden") {
          void saved.current();
        }
      }, intervalMs);
    };

    const stop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        stop();
      } else {
        void saved.current();
        start();
      }
    };

    start();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs, enabled]);
}
