import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// jsdom has no native dialog layout or modal implementation.
HTMLDialogElement.prototype.showModal = function () { this.open = true; };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
