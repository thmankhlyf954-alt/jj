"use client";
import { useEffect, useRef } from "react";
import { backStack } from "./back-stack";

/** While `active`, Back (Android button or browser) calls onClose instead of leaving the app; false from it means "stays open". */
export function useBackLayer(active: boolean, onClose: () => unknown): void {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!active) return;
    const release = backStack()?.push(() => close.current());
    return () => release?.();
  }, [active]);
}
