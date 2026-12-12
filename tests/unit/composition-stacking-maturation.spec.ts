import { describe, it, expect, beforeEach, afterEach } from "vitest";
import StarterKit from "@tiptap/starter-kit";
import { createDocumentEditor } from "../../src/compose";
import { createDocumentPresentation } from "../../src/presentation/index";

describe("Composition Layer Maturation — internal stacking coherence", () => {
  let host: HTMLElement;
  let originalGetBCR: typeof window.Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);

    originalGetBCR = window.Element.prototype.getBoundingClientRect;
    window.Element.prototype.getBoundingClientRect = function () {
      return {
        width: 816,
        height: 1056,
        top: 0,
        left: 0,
        bottom: 1056,
        right: 816,
        x: 0,
        y: 0,
        toJSON: () => {},
      } as DOMRect;
    };
  });

  afterEach(() => {
    window.Element.prototype.getBoundingClientRect = originalGetBCR;
    if (host.parentNode) {
      host.parentNode.removeChild(host);
    }
  });

  it("positions core mount above presentation layer (z-index: 1) and keeps wrapper/overlay structure coherent", () => {
    const instance = createDocumentEditor({
      host,
      extensions: [StarterKit],
      content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Teste camadas" }] }] },
      debugOverlay: { enabled: false },
    });

    const wrapper = host.querySelector(".document-editor-composition-wrapper") as HTMLElement | null;
    const editorMount = host.querySelector(".document-editor-core-mount") as HTMLElement | null;
    const presentationLayer = host.querySelector(".document-presentation-layer") as HTMLElement | null;
    const overlayLayer = host.querySelector(".document-debug-overlay-layer") as HTMLElement | null;

    expect(wrapper).not.toBeNull();
    expect(editorMount).not.toBeNull();
    expect(presentationLayer).not.toBeNull();
    expect(overlayLayer).not.toBeNull();

    expect(wrapper!.style.position).toBe("relative");
    expect(editorMount!.style.position).toBe("relative");
    expect(editorMount!.style.zIndex).toBe("2");
    expect(editorMount!.style.width).toBe("816px");
    expect(editorMount!.style.boxSizing).toBe("border-box");
    expect(presentationLayer!.getAttribute("aria-hidden")).toBe("true");
    expect(overlayLayer!.hidden).toBe(true);

    instance.debugOverlay!.setEnabled(true);
    expect(instance.debugOverlay!.isEnabled()).toBe(true);
    expect(overlayLayer!.hidden).toBe(false);

    instance.debugOverlay!.setEnabled(false);
    expect(instance.debugOverlay!.isEnabled()).toBe(false);
    expect(overlayLayer!.hidden).toBe(true);

    instance.destroy();
    expect(host.querySelector(".document-editor-composition-wrapper")).toBeNull();
  });

  it("does not impose Compose core-mount structure on standalone createDocumentPresentation", () => {
    const manualHost = document.createElement("div");
    document.body.appendChild(manualHost);
    try {
      const pres = createDocumentPresentation(manualHost);
      expect(manualHost.querySelector(".document-editor-core-mount")).toBeNull();
      expect(manualHost.querySelector(".document-presentation-layer")).not.toBeNull();
      pres.destroy();
    } finally {
      manualHost.remove();
    }
  });
});

