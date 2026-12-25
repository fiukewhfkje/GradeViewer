import { expect, it, vi } from "vitest";
import { reserveSchoologyRead, schoologyDelay, type SchoologyBudget } from "../worker/schoology-budget";

it("enables a full refresh as soon as enough credits return", () => {
  const budget = { total: 30, requests: [...Array(7).fill(100), ...Array(23).fill(500)] };
  expect(schoologyDelay(budget, 20, 501)).toBe(0);
  expect(schoologyDelay(budget, 27, 501)).toBe(4599);
  expect(schoologyDelay(budget, 28, 501)).toBe(4999);
  expect(schoologyDelay(budget, 27, 5100)).toBe(0);
  expect(schoologyDelay({ total: 50, requests: [...Array(30).fill(100), ...Array(20).fill(4000)] }, 35, 5500)).toBe(3500);
});

it("aborts a waiting reservation immediately when the request signal aborts", async () => {
  vi.useFakeTimers();
  try {
    const budget: SchoologyBudget = {
      total: 50,
      requests: Array(50).fill(Date.now()),
    };
    const controller = new AbortController();
    const pending = reserveSchoologyRead(budget, controller.signal);
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
  } finally {
    vi.useRealTimers();
  }
});

it("paces parallel Schoology reads across refills without overspending", async () => {
  vi.useFakeTimers();
  try {
    const budget: SchoologyBudget = { total: 0, requests: [] };
    const signal = new AbortController().signal;
    const reads = Promise.all(Array.from({length: 101}, () => reserveSchoologyRead(budget, signal)));
    expect(budget.total).toBe(50);
    await vi.advanceTimersByTimeAsync(4999);
    expect(budget.total).toBe(50);
    await vi.advanceTimersByTimeAsync(1);
    expect(budget.total).toBe(100);
    await vi.advanceTimersByTimeAsync(5000);
    await reads;
    expect(budget.total).toBe(101);
  } finally {
    vi.useRealTimers();
  }
});
