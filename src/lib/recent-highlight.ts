"use client";

import { useEffect, useState } from "react";

/** ระยะเวลาไฮไลต์รายการที่เพิ่งสร้าง/แก้ (มิลลิวินาที) */
export const RECENT_HIGHLIGHT_MS = 5000;

/** คลาสออร่ากระพริบขอบสำหรับการ์ด/แถวรายการ */
export const RECENT_AURA_CLASS = "relative z-10 animate-aura-pulse";

/** คลาสออร่าสำหรับแถวตาราง (เพิ่มพื้นหลังอ่อนให้เห็นชัดบน <tr>) */
export const RECENT_AURA_ROW_CLASS =
  "relative z-10 animate-aura-pulse bg-sky-50/70";

type Listener = () => void;

const recentByKind = new Map<string, Map<string, number>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

function pruneKind(kind: string, now = Date.now()) {
  const map = recentByKind.get(kind);
  if (!map) return;
  for (const [key, expiresAt] of map) {
    if (expiresAt <= now) map.delete(key);
  }
  if (map.size === 0) recentByKind.delete(kind);
}

/** ทำเครื่องหมายรายการที่เพิ่งสร้าง/แก้ — ไฮไลต์ 5 วินาที */
export function markRecent(kind: string, key: string | null | undefined) {
  if (!key) return;
  if (typeof window === "undefined") return;
  let map = recentByKind.get(kind);
  if (!map) {
    map = new Map();
    recentByKind.set(kind, map);
  }
  const now = Date.now();
  map.set(key, now + RECENT_HIGHLIGHT_MS);
  const timerKey = `${kind}:${key}`;
  const existing = timers.get(timerKey);
  if (existing) clearTimeout(existing);
  timers.set(
    timerKey,
    setTimeout(() => {
      timers.delete(timerKey);
      const current = recentByKind.get(kind);
      const expiresAt = current?.get(key);
      if (current && expiresAt !== undefined && expiresAt <= Date.now()) {
        current.delete(key);
        if (current.size === 0) recentByKind.delete(kind);
      }
      emit();
    }, RECENT_HIGHLIGHT_MS + 60),
  );
  emit();
}

/** คีย์รายการที่ยังอยู่ในช่วงไฮไลต์ เรียงล่าสุดก่อน */
export function getRecentKeys(kind: string): string[] {
  pruneKind(kind);
  const map = recentByKind.get(kind);
  if (!map) return [];
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => key);
}

export function isRecentKey(kind: string, key: string | null | undefined) {
  if (!key) return false;
  return getRecentKeys(kind).includes(key);
}

/** Hook รับคีย์รายการที่เพิ่งสร้าง/แก้ของชนิดนั้น (อัปเดตอัตโนมัติเมื่อหมดเวลา) */
export function useRecentKeys(kind: string): string[] {
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => {
    const update = () => setKeys(getRecentKeys(kind));
    update();
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, [kind]);
  return keys;
}

/** เรียงรายการที่เพิ่งแก้ขึ้นบนสุด โดยคงลำดับเดิมของรายการอื่น */
export function sortRecentFirst<T>(
  items: T[],
  recentKeys: string[],
  getKey: (item: T) => string | null | undefined,
): T[] {
  if (recentKeys.length === 0) return items;
  const order = new Map(recentKeys.map((key, index) => [key, index]));
  return [...items].sort((a, b) => {
    const ai = order.get(getKey(a) ?? "");
    const bi = order.get(getKey(b) ?? "");
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return 0;
  });
}
