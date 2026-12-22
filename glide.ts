// Config docs:
//
//   https://glide-browser.app/config
//
// API reference:
//
//   https://glide-browser.app/api
//
// Default config files can be found here:
//
//   https://github.com/glide-browser/glide/tree/main/src/glide/browser/base/content/plugins
//
// Most default keymappings are defined here:
//
//   https://github.com/glide-browser/glide/blob/main/src/glide/browser/base/content/plugins/keymaps.mts
//
// Try typing `glide.` and see what you can do!

glide.o.hint_size = "14px";

// Variables only. Copy example.local.ts to local.ts and fill in the names.
// Does nothing unless local.ts sits next to glide.ts. local.ts is not committed.
glide.include("local.ts").catch(() => {});

// Preferences (about:config)
// Glide runs these via Firefox Services.prefs on config reload / startup.
//1. Keep full URL protocol (https://) and trailing slashes visible in the address bar
glide.prefs.set("browser.urlbar.trimURLs", false);

//2. Enable Tab Fadeout When Unloaded
//Note: This is needed for unloading tabs to play the fade to grey animation when triggered (//6. Tabs section)
//Note to the Note, I decided I don't want this after all so I set it to false
glide.prefs.set("browser.tabs.fadeOutUnloadedTabs", false);

//3. Make tabs open at the bottom of the tab list instead of underneath the current tab
glide.prefs.set("browser.tabs.insertRelatedAfterCurrent", false);

//Functions

//1. clickElement - The function that raps the tab_id: number, selector: string for mapping keybinds to website elements
//Source: ChatGPT
// Click the first element matching any of the provided CSS selectors.
// Returns true if an element was clicked, false otherwise.
// Source: Me & ChatGPT
async function clickElement(tab_id: number, ...selectors: string[]): Promise<boolean> {
    return await glide.content.execute(
        (selectors) => {
            for (const selector of selectors) {
                const element = document.querySelector(selector);
                if (element) {
                    (element as HTMLElement).click();
                    return true;
                }
            }
            return false;
        },
        {
            tab_id,
            args: [selectors],
        },
    );
}

//2. safeDel - The function that makes sure a keybind is removed cleanly after the config is reloaded, reguardless of Glide's internal cleanup state
//Source: ChatGPT
//
// WARNING: glide.keymaps.del() deletes the key AND every mapping that starts
// with it. Glide normalizes shifted keys before matching, so write shifted
// symbols as the symbol itself ("!" or "<S-!>"), never "<S-1>": "<S-1>"
// becomes plain "1" and deletes 1u, 1o and anything else under "1".
// (That exact line in local.ts was the cause of the 1u/1o bug.)
//
// For site-specific mappings prefer glide.buf.keymaps.set() (or an idempotent
// UrlEnter sync when Which-Key descriptions are needed) instead of set + cleanup.
function safeDel(
    mode: GlideMode | GlideMode[],
    key: string,
) {
    try {
        glide.keymaps.del(mode, key);
    } catch {
        // Already removed.
    }
}

// 3. Outlook Safelinks Decoder that checks the SafeLinks hostname and returns the decoded "url" parameter.
// Based on/Inspired by the SafeLink decoder implementation from sharevb/it-tools,
// originally forked from CorentinTh/it-tools.
// https://github.com/sharevb/it-tools/blob/chore/all-my-stuffs/src/tools/safelink-decoder/safelink-decoder.service.ts
//Source: ChatGPT
function decodeSafeLinksURL(safeLinksUrl: string): string | null {
    try {
        const url = new URL(safeLinksUrl);

        if (!url.hostname.toLowerCase().endsWith(".safelinks.protection.outlook.com")) {
            return null;
        }

        return url.searchParams.get("url");
    } catch {
        return null;
    }
}


//4. Normalize and validate a web URL
//Source: ChatGPT (localhost tweak: Me (claude-fable-5.1-max))
//
//Examples:
// https://apple.com → valid
// http://apple.com → valid
// apple.com → becomes https://apple.com
// www.apple.com/foo → becomes https://www.apple.com/foo
// localhost:3000 → becomes https://localhost:3000
// 10.0.1.108 → becomes https://10.0.1.108
// sdfsdfsdjf → error
// random text → error
// ftp://... → error
// empty string → error

function normalizeURL(value: string): string | null {
    value = value.trim();

    if (!value) {
        return null;
    }

    // If there is no URL scheme, assume HTTPS.
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        value = `https://${value}`;
    }

    try {
        const url = new URL(value);

        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return null;
        }

        // Require a hostname that looks like a real domain (or localhost).
        if (!url.hostname.includes(".") && url.hostname !== "localhost") {
            return null;
        }

        return url.toString();
    } catch {
        return null;
    }
}


//5. Show an error using Glide's built-in error handling
//Source: ChatGPT
function glideError(message: string): never {
    throw new Error(message);
}


//6. Read the clipboard and turn it into a validated URL.
// Shared by 1u / 1o so both validate the clipboard and fail visibly in Glide.
// Note: inside the Glide config `navigator.clipboard.readText()` runs with
// the system principal, so there is no permission prompt to worry about.
//Source: claude-fable-5.1-max
async function readClipboardURL(): Promise<string> {
    const clipboard = await navigator.clipboard.readText();
    const text = clipboard.trim();

    if (!text) {
        glideError("Clipboard is empty.");
    }

    const url = normalizeURL(text);

    if (!url) {
        glideError(`Clipboard does not contain a valid URL (got: "${text.slice(0, 40)}").`);
    }

    return url;
}


//7. Check whether the visual mode cursor is between the first and second
// characters of a word.
//
// This works across HTML text-node boundaries by using DOM Ranges to
// inspect the text immediately surrounding the actual selection focus.
//
// Examples:
//
//   hello
//   ^     → false
//
//   hello
//    ^    → true
//
//   <strong>he</strong>llo
//       ^              → true
//
//   hello <strong>world</strong>
//         ^                    → true
//
// The function deliberately checks the selection's FOCUS position,
// because that is the side of the selection where the Vim cursor is.
//Source: ChatGPT
// Returns the optional correction to send BEFORE Ctrl+Shift+Right.
// An existing selection uses Shift+Left so its anchor is preserved.
async function getVisualWordCorrection(
    tab_id: number,
): Promise<"" | "<Left>" | "<S-Left>"> {
    try {
        const results = await browser.scripting.executeScript({
            target: { tabId: tab_id, allFrames: true },
            func: (): "" | "<Left>" | "<S-Left>" => {
                // Parents of focused iframes can also report hasFocus().
                // Only the deepest focused frame should inspect its caret.
                if (!document.hasFocus()) return "";

                let active = document.activeElement;
                while (active?.shadowRoot?.activeElement) {
                    active = active.shadowRoot.activeElement;
                }
                if (active?.matches("iframe, frame")) return "";

                const segmenter = new Intl.Segmenter(undefined, {
                    granularity: "grapheme",
                });

                const isWord = (text: string) =>
                    /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_\u200c\u200d]*$/u.test(text);

                const check = (
                    before: string,
                    after: string,
                    collapsed: boolean,
                ): "" | "<Left>" | "<S-Left>" => {
                    const characters = Array.from(
                        segmenter.segment(before + after),
                    );
                    const index = characters.findIndex(
                        (part) => part.index === before.length,
                    );

                    // No boundary here means the caret is inside a grapheme,
                    // such as between a letter and its combining accent.
                    if (index < 1) return "";

                    const previous = characters[index - 1].segment;
                    const next = characters[index].segment;
                    const previousPrevious = characters[index - 2]?.segment;

                    if (
                        !isWord(previous) ||
                        !isWord(next) ||
                        (previousPrevious !== undefined &&
                            isWord(previousPrevious))
                    ) {
                        return "";
                    }

                    return collapsed ? "<Left>" : "<S-Left>";
                };

                // Firefox keeps native text-control selections separately
                // from window.getSelection(). Use the focus end, not always
                // selectionEnd, because a selection can run backwards.
                if (
                    active instanceof HTMLInputElement ||
                    active instanceof HTMLTextAreaElement
                ) {
                    const start = active.selectionStart;
                    const end = active.selectionEnd;
                    if (start === null || end === null) return "";

                    const focus =
                        active.selectionDirection === "backward"
                            ? start
                            : end;

                    return check(
                        active.value.slice(0, focus),
                        active.value.slice(focus),
                        start === end,
                    );
                }

                const selection = window.getSelection();
                if (!selection || selection.rangeCount !== 1) return "";

                const focusNode = selection.focusNode;
                const focusOffset = selection.focusOffset;
                if (!focusNode) return "";

                const styles = new Map<Element, CSSStyleDeclaration>();

                const styleOf = (element: Element) => {
                    let style = styles.get(element);
                    if (!style) {
                        style = getComputedStyle(element);
                        styles.set(element, style);
                    }
                    return style;
                };

                const isInline = (element: Element) => {
                    const display = styleOf(element).display;
                    return display === "inline" || display === "contents";
                };

                // Expand out of inline wrappers, but stay inside the nearest
                // block, editing host, or shadow root.
                let scope: Node =
                    focusNode.nodeType === Node.TEXT_NODE
                        ? focusNode.parentNode!
                        : focusNode;

                while (scope.parentNode) {
                    if (
                        scope instanceof Element &&
                        !isInline(scope)
                    ) break;

                    if (
                        scope instanceof HTMLElement &&
                        scope.isContentEditable &&
                        !scope.parentElement?.isContentEditable
                    ) break;

                    if (
                        scope.parentNode.nodeType === Node.DOCUMENT_NODE
                    ) break;

                    scope = scope.parentNode;
                    if (scope instanceof ShadowRoot) break;
                }

                let before = "";
                let after = "";
                let foundCaret = false;
                let visited = 0;
                let charactersRead = 0;
                let tooLarge = false;

                const append = (text: string) => {
                    charactersRead += text.length;
                    if (charactersRead > 100_000) {
                        tooLarge = true;
                        return;
                    }

                    if (foundCaret) after += text;
                    else before += text;
                };

                const visit = (node: Node): void => {
                    if (tooLarge) return;

                    if (++visited > 5_000) {
                        tooLarge = true;
                        return;
                    }

                    if (node.nodeType === Node.TEXT_NODE) {
                        const text = node.nodeValue ?? "";

                        if (node === focusNode) {
                            append(text.slice(0, focusOffset));
                            foundCaret = true;
                            append(text.slice(focusOffset));
                        } else {
                            append(text);
                        }
                        return;
                    }

                    if (
                        !(node instanceof Element) &&
                        !(node instanceof ShadowRoot)
                    ) return;

                    let boundary = false;

                    if (node instanceof Element) {
                        if (
                            node.matches(
                                "script, style, template, noscript",
                            )
                        ) return;

                        const style = styleOf(node);
                        if (style.display === "none") return;

                        if (
                            style.visibility !== "visible" ||
                            style.contentVisibility === "hidden" ||
                            style.userSelect === "none" ||
                            node.matches(
                                "[inert], input, textarea, select, img, br, hr, iframe, frame, canvas, svg, slot",
                            ) ||
                            (node !== scope && node.shadowRoot !== null)
                        ) {
                            // Do not invent a joined word across a line break,
                            // non-text control, or an unsupported subtree.
                            append("\n");
                            return;
                        }

                        boundary = !isInline(node);
                    }

                    if (boundary) append("\n");

                    const children = node.childNodes;
                    for (let i = 0; i <= children.length; i++) {
                        // Element focus offsets count child nodes, not letters.
                        if (
                            node === focusNode &&
                            i === focusOffset
                        ) {
                            foundCaret = true;
                        }

                        if (i < children.length) visit(children[i]);
                        if (tooLarge) return;
                    }

                    if (boundary) append("\n");
                };

                visit(scope);

                if (!foundCaret || tooLarge) return "";
                return check(before, after, selection.isCollapsed);
            },
        });

        for (const result of results) {
            if (result.error) continue;

            if (
                result.result === "<Left>" ||
                result.result === "<S-Left>"
            ) {
                return result.result;
            }
        }
    } catch {
        // Restricted pages or inaccessible frames: use native movement
        // without guessing whether an extra correction is needed.
    }

    return "";
}


//8. Focus a scrollable element on the page.
// Used by e, E, and Safe Enter so j/k scroll the chat view.
// A div with no tabindex reports tabIndex -1, and -1 is truthy, so
// `tabIndex ||= -1` never writes the attribute and focus() is a no-op.
// e prefers the scroller that holds the conversation. E is the next
// largest scrollable that is not that one.
//Source: ChatGPT (tabindex and conversation scroller: Grok)
async function focusLargestScrollable(
    tab_id: number,
    rank = 1,
): Promise<void> {
    let focused = false;
    try {
        focused = await glide.content.execute((rank: number) => {
            const scrollable = (element: HTMLElement): boolean => {
                const style = getComputedStyle(element);
                const overflow = style.overflowY;
                if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") {
                    return false;
                }
                if (style.display === "none" || style.visibility === "hidden") return false;
                return element.scrollHeight > element.clientHeight + 1 && element.clientHeight > 40;
            };

            const walk = (root: ParentNode, visit: (element: HTMLElement) => void) => {
                for (const node of root.querySelectorAll("*")) {
                    const element = node as HTMLElement;
                    visit(element);
                    if (element.shadowRoot) walk(element.shadowRoot, visit);
                }
            };

            const messageSelector = [
                '[id^="response-"]',
                '[data-testid="user-message"]',
                '[data-testid="assistant-message"]',
                '[data-testid*="conversation-turn"]',
                ".response-content-markdown",
            ].join(", ");

            const scrollerOf = (node: Element): HTMLElement | null => {
                let element = node.parentElement;
                while (element) {
                    if (scrollable(element)) return element;
                    element = element.parentElement;
                }
                return null;
            };

            let conversation: HTMLElement | null = null;
            let bestCount = 0;
            const seen = new Set<HTMLElement>();
            const considerMessages = (root: ParentNode) => {
                for (const message of root.querySelectorAll(messageSelector)) {
                    const scroller = scrollerOf(message);
                    if (!scroller || seen.has(scroller)) continue;
                    seen.add(scroller);
                    const count = scroller.querySelectorAll(messageSelector).length;
                    if (count > bestCount) {
                        conversation = scroller;
                        bestCount = count;
                    }
                }
            };
            considerMessages(document);
            walk(document, element => {
                if (element.shadowRoot) considerMessages(element.shadowRoot);
            });

            const ranked: HTMLElement[] = [];
            walk(document, element => {
                if (scrollable(element)) ranked.push(element);
            });
            ranked.sort((a, b) =>
                (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight));

            const primary = conversation ?? ranked[0] ?? null;
            const choice = rank <= 1
                ? primary
                : ranked.filter(element => element !== primary)[rank - 2] ?? null;
            if (!choice) return false;
            if (!choice.hasAttribute("tabindex")) choice.tabIndex = -1;
            choice.focus({ preventScroll: true });
            return true;
        }, { tab_id, args: [rank] });
    } catch {
        focused = false;
    }
    if (!focused && rank > 1) console.log("No second scrollable element");
}

// Move between panes left to right. ) moves right, ( moves left, and either end wraps.
// j and k are only taken over while a custom list (folders, chats) is focused.
//Source: Grok
let paneSelectionActive = false;

function armPaneSelection(): void {
    if (paneSelectionActive) return;
    paneSelectionActive = true;
    glide.keymaps.set("normal", "j", async ({ tab_id }) => {
        if (await paneItemCommand(tab_id, "move", 1)) return;
        calmPaneSelection();
        await glide.excmds.execute("caret_move down");
    });
    glide.keymaps.set("normal", "k", async ({ tab_id }) => {
        if (await paneItemCommand(tab_id, "move", -1)) return;
        calmPaneSelection();
        await glide.excmds.execute("caret_move up");
    });
    glide.keymaps.set("normal", "<Enter>", async ({ tab_id }) => {
        const opened = await paneItemCommand(tab_id, "open");
        calmPaneSelection();
        if (!opened) await glide.keys.send("<Enter>", { skip_mappings: true });
    });
}

function calmPaneSelection(): void {
    if (!paneSelectionActive) return;
    paneSelectionActive = false;
    glide.keymaps.set("normal", "j", "caret_move down");
    glide.keymaps.set("normal", "k", "caret_move up");
    safeDel("normal", "<Enter>");
}

async function focusScrollableSide(
    tab_id: number,
    direction: 1 | -1,
): Promise<void> {
    type ScrollItem = {
        frameId: number;
        id: string;
        left: number;
        top: number;
        right: number;
        current: boolean;
    };
    type FrameReport = {
        items: Array<Omit<ScrollItem, "frameId">>;
        anchor: { left: number; right: number } | null;
    };

    let frames: Array<{ frameId: number; result?: FrameReport }> = [];
    try {
        const results = await browser.scripting.executeScript({
            target: { tabId: tab_id, allFrames: true },
            func: (): FrameReport => {
                const offset = { x: 0, y: 0 };
                try {
                    let view: Window = window;
                    while (view.frameElement && view.parent && view.parent !== view) {
                        const rect = view.frameElement.getBoundingClientRect();
                        offset.x += rect.left;
                        offset.y += rect.top;
                        view = view.parent;
                    }
                } catch {
                    // A cross-origin frame has no position. Keep its own origin.
                }

                const box = (element: HTMLElement) => {
                    const rect = element.getBoundingClientRect();
                    return {
                        left: rect.left + offset.x,
                        top: rect.top + offset.y,
                        right: rect.right + offset.x,
                        width: rect.width,
                        height: rect.height,
                    };
                };

                const hidden = (element: HTMLElement) => {
                    const style = getComputedStyle(element);
                    return style.display === "none" || style.visibility === "hidden" || style.opacity === "0";
                };

                const scrollable = (element: HTMLElement): boolean => {
                    if (hidden(element)) return false;
                    const style = getComputedStyle(element);
                    const overflow = style.overflowY;
                    if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") {
                        return false;
                    }
                    const rect = box(element);
                    if (rect.width < 8 || rect.height < 40) return false;
                    return element.scrollHeight > element.clientHeight + 1;
                };

                const walk = (root: ParentNode, visit: (element: HTMLElement) => void) => {
                    for (const node of root.querySelectorAll("*")) {
                        const element = node as HTMLElement;
                        visit(element);
                        if (element.shadowRoot) walk(element.shadowRoot, visit);
                    }
                };

                const clearMarks = (root: ParentNode) => {
                    for (const node of root.querySelectorAll("*")) {
                        const element = node as HTMLElement;
                        if (element.hasAttribute("data-glide-scroll")) {
                            element.removeAttribute("data-glide-scroll");
                        }
                        if (element.hasAttribute("data-glide-item")) {
                            element.removeAttribute("data-glide-item");
                            element.style.removeProperty("outline");
                            element.style.removeProperty("outline-offset");
                        }
                        if (element.shadowRoot) clearMarks(element.shadowRoot);
                    }
                };
                clearMarks(document);

                const found: HTMLElement[] = [];
                walk(document, element => {
                    if (scrollable(element)) found.push(element);
                });

                // A folder bar still counts when every folder fits, so it
                // never overflows. Keep it even if another pane does scroll.
                const itemSelector = '[role="treeitem"], [role="option"], [role="row"], [role="menuitem"], [role="listitem"]';
                const countMatches = (root: ParentNode, selector: string) => {
                    let count = 0;
                    walk(root, element => {
                        if (element.matches(selector) && !hidden(element)) count++;
                    });
                    return count;
                };
                const rowCount = (root: ParentNode) => {
                    let count = 0;
                    walk(root, element => {
                        const tag = element.tagName;
                        if (tag !== "BUTTON" && tag !== "A") return;
                        if (hidden(element)) return;
                        const rect = box(element);
                        if (rect.height >= 18 && rect.height <= 72 && rect.width >= 32) count++;
                    });
                    return count;
                };
                const bars: HTMLElement[] = [];
                walk(document, element => {
                    if (hidden(element)) return;
                    const rect = box(element);
                    if (rect.width < 36 || rect.height < 64) return;
                    const role = element.getAttribute("role");
                    const list = role === "tree" || role === "listbox" || role === "grid" || role === "menu" || role === "list" || role === "navigation";
                    if (!list) return;
                    const items = countMatches(element, itemSelector);
                    if (items >= 2 || (role === "navigation" && rowCount(element) >= 4)) bars.push(element);
                });
                for (let i = bars.length - 1; i >= 0; i--) {
                    const bar = bars[i];
                    if (bar && bars.some(other => other !== bar && other.contains(bar))) bars.splice(i, 1);
                }
                for (const bar of bars) {
                    if (!bar || found.includes(bar)) continue;
                    const br = box(bar);
                    const covered = found.some(element => {
                        if (!element.contains(bar)) return false;
                        const er = box(element);
                        return Math.abs(er.left - br.left) < 48 && er.width < br.width * 2 + 80;
                    });
                    if (!covered) found.push(bar);
                }

                // The open email is its own stop, to the right of the message
                // list, even when that list is what currently has the selection.
                const contentPanes: HTMLElement[] = [];
                walk(document, element => {
                    if (hidden(element)) return;
                    const rect = box(element);
                    if (rect.width < 220 || rect.height < 160) return;
                    const role = element.getAttribute("role");
                    const label = (element.getAttribute("aria-label") || "").toLowerCase();
                    if (label.includes("list") || label.includes("folder")) return;
                    const named = label.includes("reading") || label.includes("message") || label.includes("conversation");
                    if (role === "main" || role === "article" || role === "document" || named) {
                        contentPanes.push(element);
                    }
                });
                for (let i = contentPanes.length - 1; i >= 0; i--) {
                    const pane = contentPanes[i];
                    if (pane && contentPanes.some(other => other !== pane && other.contains(pane))) {
                        contentPanes.splice(i, 1);
                    }
                }
                for (const pane of contentPanes) {
                    if (!pane || found.includes(pane)) continue;
                    const pr = box(pane);
                    const columns = found.filter(element => {
                        const er = box(element);
                        return er.left >= pr.left - 4 && er.right <= pr.right + 4 && er.width < pr.width * 0.8;
                    });
                    if (columns.length >= 2) continue;
                    const covered = found.some(element => {
                        const er = box(element);
                        const same = Math.abs(er.left - pr.left) < 48 && Math.abs(er.width - pr.width) < 80;
                        return same && (element.contains(pane) || pane.contains(element));
                    });
                    if (!covered) found.push(pane);
                }


                try {
                    const site = location.hostname;
                    if (!site.includes("outlook") && !site.includes("office")) throw new Error("skip");
                    const vh = window.innerHeight || 800;
                    const extras: HTMLElement[] = [];
                    walk(document, element => {
                        const style = getComputedStyle(element);
                        const row = (style.display === "flex" && style.flexDirection !== "column" && style.flexDirection !== "column-reverse")
                            || style.display === "grid";
                        if (!row) return;
                        for (const child of element.children) {
                            if (child.nodeType !== 1) continue;
                            const rect = box(child as HTMLElement);
                            if (rect.width < 80 || rect.height < vh * 0.4 || rect.top > vh * 0.35) continue;
                            extras.push(child as HTMLElement);
                        }
                    });
                    for (const extra of extras) {
                        if (found.includes(extra)) continue;
                        if (extras.some(other => other !== extra && extra.contains(other))) continue;
                        const er = box(extra);
                        const same = found.some(element => {
                            const rect = box(element);
                            return Math.abs(rect.left - er.left) < 36 && Math.abs(rect.width - er.width) < 48;
                        });
                        if (!same) found.push(extra);
                    }
                } catch {
                    // Keep the stops already found.
                }

                // A full-page scroller between two real columns, like Grok's
                // chat and the file panel, is just their wrapper. Drop it
                // when a narrower column is already in the list.
                const vw = window.innerWidth || document.documentElement.clientWidth || 1200;
                const vh = window.innerHeight || 800;
                const narrower = found.some(element => box(element).width < vw * 0.72);
                for (let i = found.length - 1; i >= 0; i--) {
                    const element = found[i];
                    if (!element) continue;
                    const holdsColumn = found.some(other => {
                        if (other === element || !element.contains(other)) return false;
                        const rect = box(other);
                        return rect.width > 100 && rect.height > vh * 0.3;
                    });
                    const pageWide = narrower && box(element).width > vw * 0.8;
                    if (holdsColumn || pageWide) found.splice(i, 1);
                }

                // Grok's file panel floats over a scroller that is still the
                // full chat width. That scroller is the "entire page" stop.
                // Drop it, and keep the conversation column if one ends
                // before the panel. Outlook is left alone.
                const host = location.hostname;
                const outlook = host.includes("outlook") || host.includes("office");
                if (!outlook) {
                    for (let i = found.length - 1; i >= 0; i--) {
                        const element = found[i];
                        if (!element) continue;
                        const rect = box(element);
                        let limit = Infinity;
                        for (const other of found) {
                            if (other === element) continue;
                            const otherRect = box(other);
                            if (otherRect.width > rect.width * 0.85) continue;
                            const overlap = Math.min(rect.right, otherRect.right) - Math.max(rect.left, otherRect.left);
                            if (overlap > otherRect.width * 0.45 && otherRect.left > rect.left + 40) {
                                limit = Math.min(limit, otherRect.left);
                            }
                        }
                        if (limit === Infinity) continue;
                        found.splice(i, 1);
                        const conversation = element.querySelector<HTMLElement>('[role="log"], [role="main"]');
                        if (!conversation || found.includes(conversation)) continue;
                        const conversationRect = box(conversation);
                        if (conversationRect.right > limit + 24 || conversationRect.width < 120 || conversationRect.height < vh * 0.3) continue;
                        found.push(conversation);
                    }
                }

                // The open email sits to the right of the message list. Add
                // that region even when it is not an overflow box.
                try {
                    if (!outlook) throw new Error("skip");
                    const lists = found.filter(element =>
                        element.getAttribute("role") === "listbox" ||
                        element.getAttribute("role") === "grid" ||
                        element.querySelector('[role="listbox"], [role="option"]') != null
                    );
                    for (const list of lists) {
                        const edge = box(list).right;
                        const righties: HTMLElement[] = [];
                        walk(document, element => {
                            if (element === list || list.contains(element) || element.contains(list)) return;
                            if (hidden(element)) return;
                            const rect = box(element);
                            if (rect.left < edge - 16) return;
                            if (rect.width < 200 || rect.width > vw * 0.8) return;
                            if (rect.height < vh * 0.4 || rect.top > vh * 0.35) return;
                            righties.push(element);
                        });
                        const leaves = righties.filter(element =>
                            !righties.some(other => other !== element && element.contains(other))
                        );
                        let best: HTMLElement | null = null;
                        let bestArea = 0;
                        for (const leaf of leaves) {
                            const rect = box(leaf);
                            const area = rect.width * rect.height;
                            if (area > bestArea) {
                                best = leaf;
                                bestArea = area;
                            }
                        }
                        if (!best || found.includes(best)) continue;
                        const br = box(best);
                        const same = found.some(element => {
                            const rect = box(element);
                            return Math.abs(rect.left - br.left) < 36 && Math.abs(rect.width - br.width) < 48;
                        });
                        if (!same) found.push(best);
                    }
                } catch {
                    // The stops already collected still work.
                }

                found.sort((a, b) => {
                    const ar = box(a);
                    const br = box(b);
                    return ar.left - br.left || ar.top - br.top;
                });

                found.forEach((element, index) => {
                    element.dataset.glideScroll = String(index);
                });

                const deepActive = (): Element | null => {
                    let node: Element | null = document.activeElement;
                    while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
                    return node;
                };

                const textField = (element: Element | null): element is HTMLElement => {
                    if (!element || element.nodeType !== 1) return false;
                    const tag = element.tagName;
                    if (tag === "TEXTAREA") return true;
                    if (tag === "INPUT") {
                        const type = ((element as HTMLInputElement).type || "text").toLowerCase();
                        return !["button", "checkbox", "radio", "submit", "reset", "file", "hidden", "image", "range", "color"].includes(type);
                    }
                    return (element as HTMLElement).isContentEditable;
                };

                const active = deepActive();
                let anchor: FrameReport["anchor"] = null;
                let currentId: string | null = null;
                if (textField(active) && document.hasFocus()) {
                    const rect = box(active);
                    anchor = { left: rect.left, right: rect.right };
                } else if (document.hasFocus()) {
                    let node: Node | null = active;
                    while (node) {
                        if (node.nodeType === 1 && found.includes(node as HTMLElement)) {
                            currentId = (node as HTMLElement).dataset.glideScroll ?? null;
                            break;
                        }
                        if (node.nodeType === 11) {
                            node = (node as ShadowRoot).host;
                            continue;
                        }
                        node = node.parentNode;
                    }
                }

                return {
                    items: found.map(element => {
                        const rect = box(element);
                        return {
                            id: element.dataset.glideScroll ?? "",
                            left: rect.left,
                            top: rect.top,
                            right: rect.right,
                            current: element.dataset.glideScroll === currentId,
                        };
                    }),
                    anchor,
                };
            },
        });
        frames = results.map(result => ({
            frameId: result.frameId ?? 0,
            result: result.result as FrameReport | undefined,
        }));
    } catch {
        console.log("No scrollable element");
        return;
    }

    const items: ScrollItem[] = [];
    let anchor: { left: number; right: number } | null = null;
    for (const frame of frames) {
        if (!frame.result) continue;
        if (frame.result.anchor) anchor = frame.result.anchor;
        for (const item of frame.result.items) {
            items.push({ ...item, frameId: frame.frameId });
        }
    }
    if (!items.length) {
        console.log("No scrollable element");
        return;
    }

    items.sort((a, b) => a.left - b.left || a.top - b.top);
    const current = items.findIndex(item => item.current);
    let index: number;
    if (anchor) {
        if (direction > 0) {
            const next = items.findIndex(item => item.left >= anchor.right - 8);
            index = next === -1 ? 0 : next;
        } else {
            let previous = -1;
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (item && item.right <= anchor.left + 8) previous = i;
            }
            index = previous === -1 ? items.length - 1 : previous;
        }
    } else if (current !== -1) {
        index = (current + direction + items.length) % items.length;
    } else {
        index = direction > 0 ? 0 : items.length - 1;
    }

    const choice = items[index];
    if (!choice) return;
    try {
        await browser.scripting.executeScript({
            target: { tabId: tab_id, frameIds: [choice.frameId] },
            func: (id: string) => {
                const visit = (root: ParentNode): HTMLElement | null => {
                    const marked = root.querySelector<HTMLElement>(`[data-glide-scroll="${id}"]`);
                    if (marked) return marked;
                    for (const node of root.querySelectorAll("*")) {
                        const host = node as HTMLElement;
                        if (!host.shadowRoot) continue;
                        const found = visit(host.shadowRoot);
                        if (found) return found;
                    }
                    return null;
                };
                const element = visit(document);
                if (!element) return;

                const hidden = (node: HTMLElement) => {
                    const style = getComputedStyle(node);
                    if (style.display === "none" || style.visibility === "hidden") return true;
                    const rect = node.getBoundingClientRect();
                    return rect.width < 2 || rect.height < 2;
                };
                const walk = (root: ParentNode, visitNode: (node: HTMLElement) => void) => {
                    for (const child of root.querySelectorAll("*")) {
                        const node = child as HTMLElement;
                        visitNode(node);
                        if (node.shadowRoot) walk(node.shadowRoot, visitNode);
                    }
                };
                const focusNode = (node: HTMLElement) => {
                    if (!node.hasAttribute("tabindex")) node.tabIndex = -1;
                    const rect = node.getBoundingClientRect();
                    // Scrolling a page-sized box into view yanks the layout and
                    // the next press finds nothing. Only nudge real items.
                    if (rect.height < window.innerHeight * 0.65) {
                        node.scrollIntoView({ block: "nearest", inline: "nearest" });
                    }
                    node.focus({ preventScroll: true });
                };

                const widgetSelector = '[role="tree"], [role="listbox"], [role="grid"], [role="menu"], [role="list"], [role="navigation"]';
                const itemSelector = '[role="treeitem"], [role="option"], [role="row"], [role="menuitem"], [role="listitem"]';
                const widgets: HTMLElement[] = [];
                if (element.matches(widgetSelector)) widgets.push(element);
                walk(element, node => {
                    if (node !== element && node.matches(widgetSelector)) widgets.push(node);
                });

                const collectItems = (root: ParentNode) => {
                    const items: HTMLElement[] = [];
                    walk(root, node => {
                        if (node.matches(itemSelector) && !hidden(node)) items.push(node);
                    });
                    return items;
                };

                const overlapsPane = (node: HTMLElement) => {
                    const rect = node.getBoundingClientRect();
                    return rect.left < pane.right - 8 && rect.right > pane.left + 8 && rect.width <= pane.width + 24;
                };
                const marked = (item: HTMLElement) =>
                    item.getAttribute("aria-selected") === "true" ||
                    item.getAttribute("aria-current") === "true" ||
                    item.getAttribute("aria-current") === "page" ||
                    item.querySelector("[aria-current='page'], [aria-selected='true'], [aria-current='true']") != null;
                const here = location.pathname.replace(/\/$/, "");
                const urlMatch = (item: HTMLElement) => {
                    const link = (item.tagName === "A" ? item : item.querySelector("a")) as HTMLAnchorElement | null;
                    if (!link?.href) return false;
                    try {
                        const path = new URL(link.href, location.href).pathname.replace(/\/$/, "");
                        return here.length > 1 && path === here;
                    } catch {
                        return false;
                    }
                };

                const pane = element.getBoundingClientRect();
                const paneArea = Math.max(pane.width * pane.height, 1);
                let bestItems: HTMLElement[] = [];
                let bestScore = 0;
                let bestNative = false;
                for (const widget of widgets) {
                    if (hidden(widget) || !overlapsPane(widget)) continue;
                    const widgetItems = collectItems(widget);
                    if (widget.getAttribute("role") === "list" && !widgetItems.some(item =>
                        item.getAttribute("aria-selected") === "true" || item.tabIndex >= 0
                    )) continue;
                    if (widgetItems.length < 2) continue;
                    const rect = widget.getBoundingClientRect();
                    const area = rect.width * rect.height;
                    if (area < paneArea * 0.2 && rect.height < 80) continue;
                    const selected = widgetItems.some(marked);
                    const score = area + (selected ? paneArea : 0);
                    if (score > bestScore) {
                        bestItems = widgetItems;
                        bestScore = score;
                        const role = widget.getAttribute("role");
                        bestNative = role === "listbox" || role === "grid" || widgetItems.some(item => item.getAttribute("role") === "option");
                    }
                }

                if (bestItems.length < 2) {
                    const role = element.getAttribute("role");
                    if (role !== "main" && role !== "article" && role !== "document") {
                        const rows: HTMLElement[] = [];
                        walk(element, node => {
                            const tag = node.tagName;
                            if (tag !== "BUTTON" && tag !== "A") return;
                            if (hidden(node) || !overlapsPane(node)) return;
                            const rect = node.getBoundingClientRect();
                            if (rect.height >= 18 && rect.height <= 72 && rect.width >= 32) rows.push(node);
                        });
                        if (rows.length >= 4) {
                            const lefts = rows.map(row => row.getBoundingClientRect().left);
                            const aligned = Math.max(...lefts) - Math.min(...lefts) < 32;
                            const height = rows.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0);
                            if (aligned && height > pane.height * 0.3) bestItems = rows;
                        }
                    }
                }

                const choose = (items: HTMLElement[]) =>
                    items.find(marked) ?? items.find(urlMatch) ?? items.find(item => item.tabIndex >= 0) ?? items[0];

                if (bestNative && bestItems.length >= 2) {
                    const selected = choose(bestItems);
                    if (selected) focusNode(selected);
                    else focusNode(element);
                    return;
                }

                if (bestItems.length >= 2) {
                    bestItems.sort((a, b) => {
                        const ar = a.getBoundingClientRect();
                        const br = b.getBoundingClientRect();
                        return ar.top - br.top || ar.left - br.left;
                    });
                    bestItems.forEach((item, index) => {
                        item.dataset.glideItem = String(index);
                    });
                    const selected = choose(bestItems);
                    if (selected) {
                        selected.style.setProperty("outline", "2px solid #0f6cbd", "important");
                        selected.style.setProperty("outline-offset", "-2px", "important");
                        const flag = "__glidePaneOutline";
                        const holder = window as unknown as Record<string, boolean>;
                        if (!holder[flag]) {
                            holder[flag] = true;
                            document.addEventListener("focusin", () => {
                                let node: Node | null = document.activeElement;
                                while (node && (node as Element).shadowRoot?.activeElement) {
                                    node = (node as Element).shadowRoot!.activeElement;
                                }
                                let cursor: Node | null = node;
                                while (cursor) {
                                    if (cursor.nodeType === 1 && (cursor as HTMLElement).dataset.glideItem != null) return;
                                    if (cursor.nodeType === 11) cursor = (cursor as ShadowRoot).host;
                                    else cursor = cursor.parentNode;
                                }
                                const clear = (root: ParentNode) => {
                                    for (const child of root.querySelectorAll("*")) {
                                        const entry = child as HTMLElement;
                                        if (entry.dataset.glideItem != null) {
                                            entry.style.removeProperty("outline");
                                            entry.style.removeProperty("outline-offset");
                                            entry.removeAttribute("data-glide-item");
                                        }
                                        if (entry.shadowRoot) clear(entry.shadowRoot);
                                    }
                                };
                                clear(document);
                            }, true);
                        }
                        focusNode(selected);
                        return;
                    }
                }

                let scroller = element;
                let room = element.scrollHeight - element.clientHeight;
                walk(element, node => {
                    if (hidden(node) || node.clientHeight < 80) return;
                    const rect = node.getBoundingClientRect();
                    if (rect.left < pane.left - 4 || rect.right > pane.right + 12) return;
                    const overflow = getComputedStyle(node).overflowY;
                    if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay" && overflow !== "hidden") return;
                    const extra = node.scrollHeight - node.clientHeight;
                    if (extra > room) {
                        scroller = node;
                        room = extra;
                    }
                });
                focusNode(scroller);
            },
            args: [choice.id],
        });
    } catch {
        console.log("No scrollable element");
        calmPaneSelection();
        return;
    }

    let listed = false;
    try {
        const probed = await browser.scripting.executeScript({
            target: { tabId: tab_id, allFrames: true },
            func: () => {
                const seen = (root: ParentNode): boolean => {
                    if (root.querySelector("[data-glide-item]")) return true;
                    for (const node of root.querySelectorAll("*")) {
                        const host = node as HTMLElement;
                        if (host.shadowRoot && seen(host.shadowRoot)) return true;
                    }
                    return false;
                };
                return seen(document);
            },
        });
        listed = probed.some(result => result.result === true);
    } catch {
        listed = false;
    }
    if (listed) armPaneSelection();
    else calmPaneSelection();
}


//9. Most recently used tab
// browser.tabs.query() returns tabs in tab-strip order, so the old
// tabs.find(tab => tab.id !== tab_id) always picked the left-most ("top")
// tab. Firefox records when each tab was last activated in
// tabs.Tab.lastAccessed, so the other tab with the highest value is the
// one you were on before this one - no matter where it sits in the strip
// or when it was opened.
//
// This is deliberately stateless: Firefox is asked at the moment tu runs,
// so it stays correct across tab reordering, closed tabs, other windows,
// session restore and config reloads. (An MRU list kept in the config
// would forget everything on reload.)

type TabForMru = {
    id?: number;
    hidden?: boolean;
    lastAccessed?: number;
};

function mostRecentlyUsedTab(
    tabs: TabForMru[],
    currentTabId: number,
): TabForMru | undefined {
    const currentIndex = tabs.findIndex(tab => tab.id === currentTabId);

    const candidates = tabs
        .map((tab, index) => ({ tab, index }))
        .filter(({ tab }) =>
            tab.id !== undefined &&
            tab.id !== currentTabId &&
            !tab.hidden
        );

    if (candidates.length === 0) {
        return undefined;
    }

    // Tabs Firefox has actually recorded an activation for.
    const timed = candidates.filter(({ tab }) =>
        typeof tab.lastAccessed === "number" &&
        Number.isFinite(tab.lastAccessed) &&
        tab.lastAccessed > 0
    );

    if (timed.length > 0) {
        return timed.reduce((best, entry) =>
            entry.tab.lastAccessed! > best.tab.lastAccessed!
                ? entry
                : best
        ).tab;
    }

    // Fallback when no timestamps are available (e.g. a session restored
    // with zeroed lastAccessed values): the nearest tab, preferring the
    // one to the left, which is what :tabprevious would pick.
    const before = candidates
        .filter(({ index }) => index < currentIndex)
        .sort((a, b) => b.index - a.index)[0];

    const after = candidates
        .filter(({ index }) => index > currentIndex)
        .sort((a, b) => a.index - b.index)[0];

    return (before ?? after)?.tab;
}


//Custom Keybinds and Commands

// The link under the selection, or the selection itself when it is a URL.
// Plain words stay null so the keys can still search.
async function selectedOpenURL(tab_id: number): Promise<{ url: string | null; text: string }> {
  const picked = await glide.content.execute(() => {
    const selection = window.getSelection();
    const text = selection?.toString() ?? "";
    if (!selection || selection.rangeCount === 0) return { href: null as string | null, text };
    const linkOf = (node: Node | null): HTMLAnchorElement | null => {
      const element = node == null ? null : node.nodeType === 1 ? node as Element : node.parentElement;
      const link = element?.closest("a[href]");
      return link instanceof HTMLAnchorElement ? link : null;
    };
    const start = linkOf(selection.anchorNode);
    const end = linkOf(selection.focusNode);
    const link = start && start === end ? start : null;
    const href = link && (link.protocol === "http:" || link.protocol === "https:") ? link.href : null;
    return { href, text };
  }, { tab_id });

  const text = (picked?.text ?? "").trim();
  if (picked?.href) return { url: picked.href, text };
  const bare = text.replace(/^<([^>]+)>$/, "$1").replace(/^["']|["']$/g, "");
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(bare);
  const hostish = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(bare);
  if (/\s/.test(bare) || (!explicit && !hostish)) return { url: null, text };
  return { url: normalizeURL(bare), text };
}

//1. Open the selection, or search its meaning. ` does the plain search.
//Source: ChatGPT
glide.keymaps.set(["normal", "visual"], "~", async ({ tab_id }) => {
  const { url, text } = await selectedOpenURL(tab_id);
  if (url) {
    await browser.tabs.create({ url });
    return;
  }
  if (!text) return;

  const query = encodeURIComponent(text);
  await glide.excmds.execute(
    `tab_new https://duckduckgo.com/?q=${query}%20meaning`
  );
}, {
  description: "Open the selected link, or search its meaning",
});


//2. Open the selection, or search it.
//Source: ChatGPT
glide.keymaps.set(["normal", "visual"], "`", async ({ tab_id }) => {
  const { url, text } = await selectedOpenURL(tab_id);
  if (url) {
    await browser.tabs.create({ url });
    return;
  }
  if (!text) return;

  const query = encodeURIComponent(text);
  await glide.excmds.execute(
    `tab_new https://duckduckgo.com/?q=${query}`
  );
}, {
  description: "Open the selected link, or search it",
});


//3. Open keyword bookmark in a new tab with n in normal mode
// Opens a dedicated commandline prompt to enter a Firefox keyword bookmark or search query
// without needing to type :ne first.
//Source: ChatGPT & Me
safeDel("normal", "n");

glide.keymaps.set("normal", "n", async () => {
    await glide.commandline.show({
        title: "keyword",
        options: [
            {
                label: "Keyword bookmark",
                description: "Open keyword in a new tab",
                matches: () => true,
                async execute({ input }) {
                    const query = input.trim();
                    if (!query) {
                        return;
                    }

                    await glide.excmds.execute(
                        "tab_new about:blank",
                    );

                    await new Promise(resolve => setTimeout(resolve, 100));

                    await glide.excmds.execute(
                        "mode_change insert",
                    );

                    await glide.keys.send("<C-l>");
                    await glide.keys.send(query);
                    await glide.keys.send("<Enter>");
                },
            },
        ],
    });
}, {
    description: "Open keyword bookmark prompt in a new tab",
});


//4. Adding more vim motions dw, db, d$, d0, yy, p
//Source: Me

//dw - Cut from the cursor through the next word
//Source: ChatGPT
safeDel("op-pending", "w");

glide.keymaps.set("op-pending", "w", async () => {
    try {
        await glide.keys.send(
            "<Left><C-S-Right><C-x><Right>",
            { skip_mappings: true },
        );
    } finally {
        await glide.excmds.execute(
            "mode_change normal",
        );
    }
}, {
    description: "Cut to next word",
});

//db - Delete backward one word and exit operator-pending mode
safeDel("op-pending", "b");

glide.keymaps.set("op-pending", "b", async () => {
    try {
        await glide.keys.send(
            "<C-S-Left><Backspace>",
            { skip_mappings: true },
        );
    } finally {
        await glide.excmds.execute(
            "mode_change normal",
        );
    }
}, {
    description: "Delete backward one word",
});

//d$ - Delete from cursor to end of line and exit operator-pending mode
safeDel("op-pending", "$");

glide.keymaps.set("op-pending", "$", async () => {
    try {
        await glide.keys.send(
            "<Left><S-End><Backspace>",
            { skip_mappings: true },
        );
    } finally {
        await glide.excmds.execute(
            "mode_change normal",
        );
    }
}, {
    description: "Delete to end of line",
});

//d0 - Delete from cursor to start of line and exit operator-pending mode
safeDel("op-pending", "0");

glide.keymaps.set("op-pending", "0", async () => {
    try {
        await glide.keys.send(
            "<S-Home><Backspace>",
            { skip_mappings: true },
        );
    } finally {
        await glide.excmds.execute(
            "mode_change normal",
        );
    }
}, {
    description: "Delete to start of line",
});

//dG - Delete the current line and everything below it
//Source: ChatGPT
safeDel("op-pending", "<S-g>");

glide.keymaps.set("op-pending", "<S-g>", async () => {
    try {
        await glide.keys.send(
            "<Home><Left><C-S-End><Backspace>",
            { skip_mappings: true },
        );
    } finally {
        await glide.excmds.execute(
            "mode_change normal",
        );
    }
}, {
    description: "Delete current line through end of text",
});

//dd - Cut the current line, then delete the newline
//Source: ChatGPT
safeDel("normal", "dd");
safeDel("op-pending", "d");

glide.keymaps.set("op-pending", "d", async () => {
    try {
        await glide.keys.send(
            "<Home><S-End><C-x><Delete>",
            { skip_mappings: true },
        );
    } finally {
        await glide.excmds.execute(
            "mode_change normal",
        );
    }
}, {
    description: "Cut current line",
});

//yy remapped to copy current line to clipboard in normal mode
safeDel("normal", "yy");

glide.keymaps.set("normal", "yy", async () => {
    await glide.keys.send("<Home>");
    await glide.keys.send("<S-End>");
    await glide.keys.send("<C-c>");
    await glide.keys.send("<Right>");
}, {
    description: "Yank current line",
});

//yG - Copy the current line and everything below it
//Source: ChatGPT
safeDel("normal", "yG");

glide.keymaps.set("normal", "yG", async () => {
    // Select the current line through the end of the text.
    await glide.keys.send(
        "<Home><C-S-End>",
        { skip_mappings: true },
    );

    // Copy the selected text.
    await glide.keys.send(
        "<C-c>",
        { skip_mappings: true },
    );

    // Collapse the selection without leaving the editor.
    await glide.keys.send(
        "<Left>",
        { skip_mappings: true },
    );
}, {
    description: "Yank current line through end of text",
});

//p to paste in normal mode
glide.keymaps.set("normal", "p", async () => {
    await glide.keys.send("<C-v>");
}, {
    description: "Paste from clipboard",
});

//ctrl + r to redo in normal mode
glide.keymaps.set("normal", "<C-r>", async () => {
    await glide.keys.send("<C-S-z>");
}, {
    description: "Redo",
});

//gg and shift + g from Page Home and End to the Bottom and Top of the Text Block
safeDel("normal", "<S-g>");
safeDel("normal", "gg");

glide.keymaps.set("normal", "<S-g>", async () => {
    await glide.keys.send("<C-End>");
}, {
    description: "Move cursor to end of text",
});

glide.keymaps.set("normal", "gg", async () => {
    await glide.keys.send("<C-Home>");
}, {
    description: "Move cursor to start of text",
});

//visual mode - Making Visual Mode better

//a. Make j and k actually select line by line
glide.keymaps.set("visual", "j", async () => {
    await glide.keys.send("<S-Down>");
}, {
    description: "Extend selection down one line",
});
glide.keymaps.set("visual", "k", async () => {
    await glide.keys.send("<S-Up>");
}, {
    description: "Extend selection up one line",
});

//b. Make w and b actually select forwards and backwards one word
glide.keymaps.set("visual", "b", async () => {
    await glide.keys.send("<C-S-Left>");
}, {
    description: "Extend selection backward one word",
});

//c. Make gg and shift + g actually select to the bottom or top in visual mode
glide.keymaps.set("visual", "<S-g>", async () => {
    await glide.keys.send("<C-S-End>");
}, {
    description: "Extend selection to end of text",
});
glide.keymaps.set("visual", "gg", async () => {
    await glide.keys.send("<C-S-Home>");
}, {
    description: "Extend selection to start of text",
});

//d. Make 0 and $ actually go to the beginning and end of the line
glide.keymaps.set("visual", "$", async () => {
    await glide.keys.send("<S-End>");
}, {
    description: "Extend selection to end of line",
});
glide.keymaps.set("visual", "0", async () => {
    await glide.keys.send("<S-Home>");
}, {
    description: "Extend selection to start of line",
});

//e. Make <leader>v turn on caret browsing
glide.keymaps.set("normal", "<leader>v", async () => {
    await glide.keys.send("<F7>");
}, {
    description: "Toggle caret browsing",
});

//f. Visual-mode w: correct the first-character offset, then extend by word.
// The actual browser cursor is effectively positioned to the right of the
// vim style cursor. That puts the cursor between the first and second letter
// of the word when using w in visual mode, so this moves back one character
// at the beggining of the word before extending the selection with Ctrl+Right.
safeDel("visual", "w");
glide.keymaps.set("visual", "w", async ({ tab_id }) => {
    const correction = await getVisualWordCorrection(tab_id);

    // Do not send delayed keys to a different tab or after leaving Visual mode.
    if (
        glide.ctx.mode !== "visual" ||
        (await glide.tabs.active()).id !== tab_id
    ) return;

    await glide.keys.send(`${correction}<C-S-Right>`, {
        skip_mappings: true,
    });
}, {
    description: "Extend selection forward one word",
});

//g. Visual-mode d: cut selected text to the system clipboard.
safeDel("visual", "d");
glide.keymaps.set("visual", "d", async ({ tab_id }) => {
    const selected = await glide.content.execute(
        () => window.getSelection()?.toString() ?? "",
        { tab_id },
    );

    if (!selected) return;
    await navigator.clipboard.writeText(selected);
    await glide.keys.send("<Del>");
    await glide.excmds.execute("mode_change normal");
}, { description: "Cut selected text to clipboard" });


//shift o to insert a line above in normal mode
safeDel("normal", "<S-o>");

glide.keymaps.set("normal", "<S-o>", async () => {
    await glide.excmds.execute("mode_change insert");
    await glide.keys.send("<Home><S-Enter><Up>", {
        skip_mappings: true,
    });
}, {
    description: "Open new line above",
});

// Fix open a new line below the current line.
//
// Glide's built-in `o` can split text at the current caret position
// on some web editors.
//
// Instead:
//   1. Enter Insert mode.
//   2. Move to the end of the current line.
//   3. Send Enter directly to the webpage.
//
// Source: ChatGPT

safeDel("normal", "o");

glide.keymaps.set(
    "normal", "o",
    async () => {
        await glide.excmds.execute(
            "mode_change insert",
        );

        await glide.keys.send(
            "<End><S-Enter>",
            {
                skip_mappings: true,
            },
        );
    },
    {
        description: "Open new line below",
    },
);


//5. Tabs

//A. Set the current tab's wake lock to on (make's so the computer doesn't sleep)
//Source: ChatGPT
glide.keymaps.set("normal", "tw", async ({ tab_id }) => {
    const result = await glide.content.execute(
        async () => {
            const w = window as any;

            if (w.__wakeLock) {
                await w.__wakeLock.release();
                w.__wakeLock = undefined;
                return "released";
            }

            w.__wakeLock =
                await navigator.wakeLock.request("screen");

            return "acquired";
        },
        {
            tab_id,
        },
    );

    console.log(result);
}, {
    description: "Toggle screen wake lock for current tab",
});

//B. tmn / tmm / tmb - Move the current tab out, and put it back
// Source: ChatGPT (tmb: Grok)
//
// safeDel("tm") first. It deletes tm and every mapping that starts with tm,
// so it has to run before tmn, tmm, and tmb are registered.
//
// Each window evaluates this file on its own, so a Map here is invisible
// to the window tmn or tmm just opened. Homes live in the profile instead.
// Tab ids do not survive a browser restart; a stale entry just fails the
// window lookup below.

type TabHome = { windowId: number; index: number };

const tabHomeFile = glide.path.join(glide.path.profile_dir, "glide-tab-homes.json");
let tabHomeWrites: Promise<void> = Promise.resolve();

async function tabHomeRead(): Promise<Record<string, TabHome>> {
    if (!(await glide.fs.exists(tabHomeFile))) return {};
    try {
        const data = JSON.parse(await glide.fs.read(tabHomeFile, "utf8"));
        if (!data || data.version !== 1 || typeof data.homes !== "object" || data.homes == null) {
            return {};
        }
        return { ...data.homes };
    } catch {
        return {};
    }
}

function tabHomeChange(
    update: (homes: Record<string, TabHome>) => Record<string, TabHome>,
): Promise<void> {
    const task = tabHomeWrites.then(async () => {
        const next = update(await tabHomeRead());
        await glide.fs.write(tabHomeFile, JSON.stringify({ version: 1, homes: next }));
    });
    tabHomeWrites = task.catch(() => {});
    return task;
}

async function rememberTabHome(tabId: number): Promise<void> {
    const tab = await browser.tabs.get(tabId);
    await tabHomeChange(homes => {
        homes[String(tabId)] = { windowId: tab.windowId, index: tab.index };
        return homes;
    });
}

function isBlankTab(tab: browser.tabs.Tab): boolean {
    const url = tab.url || tab.pendingUrl || "";
    return url === ""
        || url === "about:blank"
        || url.startsWith("about:blank")
        || url === "about:newtab"
        || url.startsWith("about:newtab")
        || url === "about:home";
}

// A pop sometimes leaves a new about:blank behind so the old window is not empty.
async function closeNewBlankTabs(windowId: number, before: Set<number>): Promise<void> {
    const tabs = await browser.tabs.query({ windowId });
    const blanks = tabs.filter(tab => tab.id != null && !before.has(tab.id) && isBlankTab(tab));
    if (blanks.length === 0 || blanks.length >= tabs.length) return;
    await browser.tabs.remove(blanks.map(tab => tab.id!));
}

// Ask before the pop. Firefox selects a replacement as the tab leaves, and
// that updates lastAccessed, so a query afterwards just returns the tab
// Firefox already picked. Same lastAccessed choice as tuu.
async function tabToReturnTo(windowId: number, leavingTabId: number): Promise<number | undefined> {
    const tabs = await browser.tabs.query({ windowId });
    return mostRecentlyUsedTab(tabs, leavingTabId)?.id;
}

// Select the previous tab before the pop, so Firefox never activates the
// neighbor. Does not focus the window: tmn's new window keeps focus.
async function selectTab(tabId: number | undefined): Promise<void> {
    if (tabId == null) return;
    await browser.tabs.update(tabId, { active: true });
}

// The mini window takes focus as it opens. Give it back without changing
// which tab is selected.
function focusWindow(windowId: number): void {
    void browser.windows.update(windowId, { focused: true });
    setTimeout(() => {
        void browser.windows.update(windowId, { focused: true });
    }, 200);
}

safeDel("normal", "tm");

glide.keymaps.set("normal", "tmn", async ({ tab_id }) => {
    const originWindowId = (await browser.tabs.get(tab_id)).windowId;
    const returnTo = await tabToReturnTo(originWindowId, tab_id);
    await rememberTabHome(tab_id);
    await selectTab(returnTo);
    const created = await browser.windows.create({
        tabId: tab_id,
    });
    const movedId = created.tabs?.find(tab => tab.id != null)?.id;
    if (movedId != null && movedId !== tab_id) {
        await tabHomeChange(homes => {
            const home = homes[String(tab_id)];
            delete homes[String(tab_id)];
            if (home) homes[String(movedId)] = home;
            return homes;
        });
    }
}, {
    description: "Move tab to a new window",
});

// Firefox's mini window is not a WebExtensions window type. Pop the real
// tab through MiniWindowManager, the same chrome path as Move to Mini Window.
// The config document is a mirror, so reach the tab from browser UI.
// Leave focus on the tab that was active before this one. The mini window stays
// unfocused until it is clicked, which is also when tmb will see it.
glide.keymaps.set("normal", "tmm", async ({ tab_id }) => {
    const tab = await browser.tabs.get(tab_id);
    const originWindowId = tab.windowId;
    const returnTo = await tabToReturnTo(originWindowId, tab_id);
    document.querySelector('.tabbrowser-tab[selected]:not([selected="false"])')
        ?.setAttribute("data-glide-pop", "");
    await selectTab(returnTo);
    const before = new Set(
        (await browser.tabs.query({ windowId: originWindowId }))
            .map(item => item.id)
            .filter((id): id is number => id != null),
    );
    await rememberTabHome(tab_id);

    const popped = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2000);
        glide.hints.show({
            location: "browser-ui",
            selector: "#PanelUI-menu-button",
            auto_activate: true,
            async action({ content }) {
                clearTimeout(timer);
                try {
                    const opened = await content.execute((anchor) => {
                        const selected = anchor.ownerDocument.querySelector<HTMLElement>(
                            ".tabbrowser-tab[data-glide-pop]",
                        );
                        if (!selected) throw new Error("No tab marked to move.");
                        selected.removeAttribute("data-glide-pop");
                        const view = (selected.ownerGlobal ?? selected.ownerDocument.defaultView) as (Window & {
                            ChromeUtils?: {
                                importESModule(url: string): {
                                    MiniWindowManager?: {
                                        popTab(tab: Element, entryPoint: string): Promise<unknown>;
                                    };
                                };
                            };
                        }) | null;
                        const ChromeUtils = view?.ChromeUtils;
                        if (!ChromeUtils?.importESModule) {
                            throw new Error("Mini window is not available in this Glide build.");
                        }
                        const { MiniWindowManager } = ChromeUtils.importESModule(
                            "moz-src:///browser/components/miniwindow/MiniWindowManager.sys.mjs",
                        );
                        if (!MiniWindowManager?.popTab) {
                            throw new Error("Mini window is not available in this Glide build.");
                        }
                        return MiniWindowManager.popTab(selected, "glide").then(result => result != null);
                    });
                    resolve(opened === true);
                } catch (error) {
                    console.error("[tmm]", error);
                    resolve(false);
                }
            },
        });
    });
    document.querySelector("[data-glide-pop]")?.removeAttribute("data-glide-pop");
    if (!popped) return;

    await closeNewBlankTabs(originWindowId, before);
    focusWindow(originWindowId);
}, {
    description: "Move tab to a Firefox mini window",
});

// A mini window's Put tab back button is #mini-window-restore-button.
// Its toolbar is slid off the top until revealed, so show it, then press
// the button. That is Firefox's own restore, which focuses the tab and
// does not invent a blank one. tabs.move does both of those wrong, and
// closing the source window afterwards kills this script before focus runs.

function pressPutTabBack(): Promise<boolean> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 1000);
        glide.hints.show({
            location: "browser-ui",
            selector: "#mini-window-restore-button",
            auto_activate: true,
            async action({ content }) {
                clearTimeout(timer);
                try {
                    const pressed = await content.execute((button) => {
                        const el = button as HTMLElement & { doCommand?: () => void };
                        if (el.doCommand) el.doCommand();
                        else el.dispatchEvent(new Event("command", { bubbles: true }));
                        return true;
                    });
                    resolve(pressed === true);
                } catch (error) {
                    console.error("[tmb]", error);
                    resolve(false);
                }
            },
        });
    });
}

glide.keymaps.set("normal", "tmb", async ({ tab_id }) => {
    const home = (await tabHomeRead())[String(tab_id)];
    if (!home) return;

    try {
        await browser.windows.get(home.windowId);
    } catch {
        await tabHomeChange(homes => {
            delete homes[String(tab_id)];
            return homes;
        });
        glideError("The window this tab came from is closed.");
    }

    const restore = document.getElementById("mini-window-restore-button");
    if (restore && !restore.hasAttribute("hidden")) {
        const toolbox = document.getElementById("navigator-toolbox");
        if (toolbox) {
            toolbox.classList.add("mini-window-revealed");
            toolbox.style.setProperty("transform", "none", "important");
            toolbox.style.setProperty("opacity", "1", "important");
        }
        await new Promise(resolve => setTimeout(resolve, 100));
        if (await pressPutTabBack()) {
            await tabHomeChange(homes => {
                delete homes[String(tab_id)];
                return homes;
            });
        }
        return;
    }

    const source = await browser.tabs.get(tab_id);
    const sourceWindowId = source.windowId;
    const sourceCount = (await browser.tabs.query({ windowId: sourceWindowId })).length;
    const homeBefore = new Set(
        (await browser.tabs.query({ windowId: home.windowId }))
            .map(item => item.id)
            .filter((id): id is number => id != null),
    );

    let planted = false;
    if (sourceCount === 1 && sourceWindowId !== home.windowId) {
        await browser.tabs.create({ windowId: sourceWindowId, url: "about:blank", active: false });
        planted = true;
    }

    const moved = await browser.tabs.move(tab_id, { windowId: home.windowId, index: home.index });
    const landed = Array.isArray(moved) ? moved[0] : moved;
    const landedId = landed?.id ?? tab_id;
    await new Promise(resolve => setTimeout(resolve, 50));
    await closeNewBlankTabs(home.windowId, homeBefore);
    await browser.windows.update(home.windowId, { focused: true });
    await browser.tabs.update(landedId, { active: true });
    await tabHomeChange(homes => {
        delete homes[String(tab_id)];
        return homes;
    });
    if (planted && sourceWindowId !== home.windowId) {
        await browser.windows.remove(sourceWindowId).catch(() => undefined);
    }
}, {
    description: "Move tab back to where it was",
});

//C. Tab Unloading: tuu (MRU current), tua (all other tabs), tuf (hint to unload)
// Source: ChatGPT & Me (MRU selection: claude-fable-5.1-max)

// Clean up old two-key mappings so tu becomes a submenu prefix
safeDel("normal", "tu");
safeDel("normal", "tU");

// a. tuu - Unload current tab after switching to the most recently used tab
safeDel("normal", "tuu");

glide.keymaps.set("normal", "tuu", async ({ tab_id }) => {
    const tabs = await browser.tabs.query({
        currentWindow: true,
    });

    const current = tabs.find(tab => tab.id === tab_id);

    if (!current) {
        return;
    }

    // The tab that was active before this one, not the left-most tab.
    const nextTab = mostRecentlyUsedTab(tabs, tab_id);

    if (!nextTab?.id) {
        throw new Error(
            "Cannot unload the only tab in the window.",
        );
    }

    // Switch first, then unload the original.
    await browser.tabs.update(nextTab.id, {
        active: true,
    });

    await glide.tabs.unload(tab_id);
}, {
    description: "Switch to most recently used tab and unload current tab",
});

// b. tua - Unload all tabs except the current one
safeDel("normal", "tua");

glide.keymaps.set("normal", "tua", async ({ tab_id }) => {
    const tabs = await browser.tabs.query({
        currentWindow: true,
    });

    const unloadIds = tabs
        .filter(tab =>
            tab.id !== undefined &&
            tab.id !== tab_id &&
            !tab.discarded
        )
        .map(tab => tab.id!);

    if (unloadIds.length === 0) {
        return;
    }

    await browser.tabs.discard(unloadIds);
}, {
    description: "Unload all tabs except the current one",
});

// c. tuf - Hint all tabs and unload whichever is chosen from the hint
safeDel("normal", "tuf");

glide.keymaps.set("normal", "tuf", ({ tab_id }) => {
    glide.hints.show({
        location: "browser-ui",
        selector: ".tabbrowser-tab, .tab-group-label, #tabs-newtab-button.toolbarbutton-1",
        async action({ content }) {
            const tabInfo = await content.execute((element) => {
                const tab = (element as HTMLElement).closest(".tabbrowser-tab");
                if (!tab) return null;
                const allTabs = Array.from(document.querySelectorAll(".tabbrowser-tab"));
                return {
                    index: allTabs.indexOf(tab),
                };
            });

            if (!tabInfo || tabInfo.index === -1) {
                return;
            }

            const tabs = await browser.tabs.query({
                currentWindow: true,
            });

            const targetTab = tabs[tabInfo.index];
            if (!targetTab?.id) {
                return;
            }

            // If the user selected the currently active tab, switch to the
            // MRU tab first so it can be unloaded without throwing an error.
            if (targetTab.active || targetTab.id === tab_id) {
                const nextTab = mostRecentlyUsedTab(tabs, targetTab.id);
                if (!nextTab?.id) {
                    throw new Error("Cannot unload the only tab in the window.");
                }
                await browser.tabs.update(nextTab.id, { active: true });
            }

            await glide.tabs.unload(targetTab.id);
        },
    });
}, {
    description: "Hint tabs and unload chosen tab",
});

// E. ts — Send current tab to a Firefox Sync device.
// Uses supported Glide APIs and ordinary DOM operations only.

const sendTab = (() => {
    // Picker choices, in display order. Keep these names identical to Firefox.
    // A choice is checked against the live device list before anything is sent.
    const deviceOrder = [
        "iPhone 17 Pro",
        "Miniature Superman",
        "Metro Man",
        "deck's Firefox on david",
        "Glide Kasm Ubuntu Jammy VPN",
    ];
    const aliases: Record<string, string> = {
        "iPhone 17 Pro": "i",
        "Miniature Superman": "ms",
        "Metro Man": "mm",
        "deck's Firefox on david": "d",
        "Glide Kasm Ubuntu Jammy VPN": "k",
    };
    const dryRun = false; // true focuses the Send button without clicking it.
    const debug = true;
    const requestAttribute = "data-glide-send-tab-request";
    const runningAttribute = "data-glide-send-tab-running";
    const menuSelector = "#PanelUI-menu-button";
    let busy = false;

    // Reloading this section invalidates an older in-progress request.
    document.querySelector(menuSelector)?.removeAttribute(requestAttribute);
    document.querySelector(menuSelector)?.removeAttribute(runningAttribute);

    const pause = (ms: number) =>
        new Promise<void>(resolve => setTimeout(resolve, ms));
    const menuOpen = () =>
        document.getElementById("appMenu-popup")
            ?.getAttribute("panelopen") === "true";
    const key = (sequence: string) =>
        glide.keys.send(sequence, { skip_mappings: true });

    async function closeMenu(): Promise<void> {
        for (let i = 0; i < 3 && menuOpen(); i++) {
            await key("<Esc>");
            await pause(60);
        }
        if (menuOpen()) throw new Error("Firefox menu did not close.");
    }

    async function openMenu(): Promise<void> {
        // A known starting view prevents reusing an unrelated open submenu.
        await closeMenu();
        glide.hints.show({
            location: "browser-ui",
            selector: menuSelector,
            auto_activate: true,
        });
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline) {
            if (menuOpen()) return;
            await pause(30);
        }
        throw new Error("Hamburger menu did not open.");
    }

    // This callback runs on the REAL browser UI through Glide's hint API.
    // It must be self-contained: it cannot capture variables from glide.ts.
    async function activateDevice(menuButton: HTMLElement) {
        const requestAttribute = "data-glide-send-tab-request";
        const runningAttribute = "data-glide-send-tab-running";
        const raw = menuButton.getAttribute(requestAttribute);
        if (!raw) throw new Error("Send Tab request expired or was cancelled.");

        const request = JSON.parse(raw) as {
            token: string;
            device: string;
            linkedPanel: string;
            expires: number;
            dryRun: boolean;
        };
        if (menuButton.hasAttribute(runningAttribute)) {
            throw new Error("A Send Tab request is already running.");
        }
        menuButton.setAttribute(runningAttribute, request.token);

        const doc = menuButton.ownerDocument;
        const win = doc.defaultView!;
        let cancelled = false;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") cancelled = true;
        };
        doc.addEventListener("keydown", onKey, true);

        const pause = (ms: number) =>
            new Promise<void>(resolve => setTimeout(resolve, ms));
        const guard = () => {
            if (
                cancelled ||
                menuButton.getAttribute(requestAttribute) !== raw ||
                Date.now() >= request.expires
            ) throw new Error("Send Tab cancelled or timed out.");

            const selected = doc.querySelector(
                '.tabbrowser-tab[selected]:not([selected="false"])',
            );
            if (
                !request.linkedPanel ||
                selected?.getAttribute("linkedpanel") !== request.linkedPanel
            ) throw new Error("Active tab changed. Send cancelled.");

            // Firefox's Send Current Page button sends ALL selected tabs
            // when the selected tab is part of a multi-selection.
            if (doc.querySelectorAll(
                '.tabbrowser-tab[multiselected]:not([multiselected="false"])',
            ).length > 1) {
                throw new Error("Multiple tabs are selected. Select just one tab first.");
            }
            if (doc.getElementById("appMenu-popup")
                ?.getAttribute("panelopen") !== "true") {
                throw new Error("Firefox menu was closed. Send cancelled.");
            }
        };

        const available = (element: Element | null): element is HTMLElement => {
            if (!element?.isConnected) return false;
            const style = win.getComputedStyle(element);
            return style.display !== "none" &&
                style.visibility === "visible" &&
                element.getClientRects().length > 0 &&
                !element.matches('[disabled="true"], [disabled=""], [aria-disabled="true"]');
        };

        async function waitFor<T>(read: () => T | null, message: string): Promise<T> {
            while (Date.now() < request.expires) {
                guard();
                const result = read();
                if (result !== null) return result;
                await pause(40);
            }
            throw new Error(message);
        }

        try {
            guard();
            const accountStatus = doc.documentElement.getAttribute("fxastatus");
            if (accountStatus && accountStatus !== "signedin") {
                throw new Error("Firefox Sync is not signed in and ready. Check your Mozilla account.");
            }
            const account = await waitFor(() => {
                for (const id of ["appMenu-fxa-label2", "appMenu-nova-fxa-label"]) {
                    const element = doc.getElementById(id);
                    if (available(element)) return element;
                }
                return null;
            }, "Mozilla account menu entry was not available.");
            account.click();

            await waitFor(() => {
                const view = doc.getElementById("PanelUI-fxa");
                const popup = doc.getElementById("appMenu-popup");
                return view?.getAttribute("visible") === "true" &&
                    popup?.contains(view) &&
                    !view.closest("panelmultiview")?.hasAttribute("transitioning")
                    ? view : null;
            }, "Mozilla account panel did not open. Check that Sync is signed in.");

            const getTarget = (): HTMLElement | null => {
                const list = doc.getElementById("PanelUI-fxa-menu-devices-list");
                if (!list || !available(list)) return null;
                const headers = [...list.querySelectorAll(
                    ".PanelUI-fxa-menu-device-header",
                )].filter(header => header.textContent?.trim() === request.device);

                if (headers.length > 1) {
                    throw new Error(`More than one device is named "${request.device}". Give them unique names in Firefox.`);
                }
                if (headers.length !== 1) return null;

                for (
                    let node = headers[0].nextElementSibling;
                    node && !node.classList.contains("PanelUI-fxa-menu-device-header");
                    node = node.nextElementSibling
                ) {
                    if (
                        node.matches('[data-l10n-id="fxa-menu-device-send-current-page"]') &&
                        available(node)
                    ) return node;
                }
                return null;
            };

            // Read current state; do not require an arbitrary number of mutations.
            // Only replacing the selected button resets this short settling period.
            let candidate: HTMLElement | null = null;
            let stableSince = 0;
            const target = await waitFor(() => {
                const current = getTarget();
                if (current !== candidate) {
                    candidate = current;
                    stableSince = Date.now();
                }
                return current && Date.now() - stableSince >= 180 ? current : null;
            }, `No ready Send button for "${request.device}". Check Firefox's device list and the current page's URL.`);

            guard();
            if (getTarget() !== target || !target.isConnected) {
                throw new Error("Device list changed at activation. Nothing was sent; try ts again.");
            }

            // Consume the request synchronously. Never automatically retry a send.
            menuButton.removeAttribute(requestAttribute);
            if (request.dryRun) {
                target.scrollIntoView({ block: "center" });
                target.focus();
                return { device: request.device, status: "dry-run" };
            }
            target.click();
            return { device: request.device, status: "activated" };
        } finally {
            doc.removeEventListener("keydown", onKey, true);
            if (menuButton.getAttribute(runningAttribute) === request.token) {
                menuButton.removeAttribute(runningAttribute);
            }
        }
    }

    async function send(device: string, origin: { id: number; url?: string }) {
        if (busy) return;
        busy = true;
        const started = Date.now();
        let button: Element | null = null;
        let raw = "";
        let finished = false;
        let ownedMenu = false;

        const sameTab = async () => {
            const current = await glide.tabs.active();
            if (current.id !== origin.id || current.url !== origin.url) {
                throw new Error("The selected tab or its URL changed. Reopen ts.");
            }
        };

        try {
            await glide.commandline.close();
            await sameTab();
            await openMenu();
            ownedMenu = true;
            await sameTab();

            button = document.querySelector(menuSelector);
            const linkedPanel = document.querySelector(
                '.tabbrowser-tab[selected]:not([selected="false"])',
            )?.getAttribute("linkedpanel");
            if (!button || !linkedPanel) {
                throw new Error("Could not identify the active browser tab.");
            }

            const token = crypto.randomUUID();
            raw = JSON.stringify({
                token, device, linkedPanel, dryRun,
                expires: Date.now() + 10_000,
            });
            button.setAttribute(requestAttribute, raw);
            // Allow Glide to mirror the request attribute to the browser UI.
            await pause(0);

            const result = await new Promise<{ device: string; status: string }>((resolve, reject) => {
                let done = false;
                const timer = setTimeout(() => {
                    if (done) return;
                    done = true;
                    if (button?.getAttribute(requestAttribute) === raw) {
                        button.removeAttribute(requestAttribute);
                    }
                    reject(new Error("Send Tab timed out. No automatic retry was made."));
                }, 11_000);

                try {
                    glide.hints.show({
                        location: "browser-ui",
                        selector: menuSelector,
                        auto_activate: true,
                        async action({ content }) {
                            try {
                                if (done) return;
                                await sameTab();
                                const result = await content.execute(activateDevice);
                                if (!done) {
                                    done = true;
                                    clearTimeout(timer);
                                    resolve(result);
                                }
                            } catch (error) {
                                if (!done) {
                                    done = true;
                                    clearTimeout(timer);
                                    reject(error);
                                }
                            }
                        },
                    });
                } catch (error) {
                    done = true;
                    clearTimeout(timer);
                    reject(error);
                }
            });

            finished = true;
            if (debug) console.log("[SendTab]", {
                ...result, elapsedMs: Date.now() - started,
            });
            // "activated" means Firefox's Send command was invoked.
            // Firefox handles delivery and its own confirmation.
        } catch (error) {
            console.error("[SendTab]", error);
            // Give the hint action time to finish its mode cleanup before
            // opening the error message in Glide's command line.
            await pause(0);
            throw error;
        } finally {
            try {
                if (button?.getAttribute(requestAttribute) === raw) {
                    button.removeAttribute(requestAttribute);
                }
                if (!finished && ownedMenu && (await glide.tabs.active()).id === origin.id) {
                    await closeMenu().catch(() => {});
                }
            } finally {
                busy = false;
            }
        }
    }

    async function showPicker(tab_id: number) {
        if (busy) return;
        const origin = await glide.tabs.active();
        if (origin.id !== tab_id) return;

        // Configured names make the picker immediate, including after startup.
        // Include additional device names if Firefox has already rendered them.
        const discovered = [...document.querySelectorAll(
            "#PanelUI-fxa-menu-devices-list .PanelUI-fxa-menu-device-header",
        )].map(element => element.textContent?.trim()).filter((name): name is string => !!name);
        const names = [...new Set([...deviceOrder, ...discovered])];
        const choices = names.map((name, index) => ({
            name, alias: aliases[name] ?? String(index + 1),
        }));

        await glide.commandline.show({
            title: "Send current tab to device",
            options: choices.map(choice => ({
                label: `${choice.alias} — ${choice.name}`,
                description: "Verify in Firefox and send current tab",
                matches({ input }) {
                    const query = input.trim().toLowerCase();
                    if (!query) return true;
                    if (choices.some(item => item.alias.toLowerCase() === query)) {
                        return choice.alias.toLowerCase() === query;
                    }
                    return choice.alias.toLowerCase().startsWith(query) ||
                        choice.name.toLowerCase().includes(query);
                },
                execute() {
                    void send(choice.name, origin).catch(async error => {
                        await glide.commandline.show({
                            title: "Send Tab stopped",
                            options: [{
                                label: error instanceof Error ? error.message : String(error),
                                description: "Press Escape to close. Details: [SendTab] in the Browser Console.",
                                execute() { void glide.commandline.close(); },
                            }],
                        });
                    });
                },
            })),
        });
    }

    return { showPicker };
})();

safeDel("normal", "ts");
glide.keymaps.set("normal", "ts", async ({ tab_id }) => {
    await sendTab.showPicker(tab_id);
}, {
    description: "Send current tab to Firefox Sync device",
});

// F. tcc — Clear cookies and site data for the current site in Firefox's
// native trust panel. Click named UI controls through Glide's browser UI hint.
const clearCurrentSiteData = (() => {
    const selector = "#trust-icon-container";
    const requestAttribute = "data-glide-clear-site-request";
    const runningAttribute = "data-glide-clear-site-running";
    let busy = false;

    // Invalidate a request left behind by a config reload.
    document.querySelector(selector)?.removeAttribute(requestAttribute);
    document.querySelector(selector)?.removeAttribute(runningAttribute);

    // Runs in the real browser UI and must not capture variables from glide.ts.
    async function activate(icon: HTMLElement): Promise<"cleared"> {
        const requestAttribute = "data-glide-clear-site-request";
        const runningAttribute = "data-glide-clear-site-running";
        const raw = icon.getAttribute(requestAttribute);
        if (!raw) throw new Error("tcc request expired or was cancelled.");
        const request = JSON.parse(raw) as {
            token: string;
            linkedPanel: string;
            expires: number;
        };
        if (icon.hasAttribute(runningAttribute)) {
            throw new Error("A tcc request is already running.");
        }
        icon.setAttribute(runningAttribute, request.token);

        const doc = icon.ownerDocument;
        const win = doc.defaultView!;
        let cancelled = false;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") cancelled = true;
        };
        doc.addEventListener("keydown", onKey, true);

        const panelIsOpen = (panel: Element | null) =>
            !!panel && (
                (panel as Element & { state?: string }).state === "open" ||
                panel.getAttribute("state") === "open" ||
                panel.getAttribute("panelopen") === "true"
            );
        const guard = (panel?: Element) => {
            if (cancelled || icon.getAttribute(requestAttribute) !== raw ||
                Date.now() >= request.expires) {
                throw new Error("tcc cancelled or timed out. Nothing was cleared.");
            }
            const selected = doc.querySelector(
                '.tabbrowser-tab[selected]:not([selected="false"])',
            );
            if (selected?.getAttribute("linkedpanel") !== request.linkedPanel) {
                throw new Error("Active tab changed. Nothing was cleared.");
            }
            if (panel && !panelIsOpen(panel)) {
                throw new Error("Trust panel closed. Nothing was cleared.");
            }
        };
        const visible = (element: Element | null): element is HTMLElement => {
            if (!element?.isConnected) return false;
            const css = win.getComputedStyle(element);
            return css.display !== "none" && css.visibility === "visible" &&
                element.getClientRects().length > 0;
        };
        const disabled = (element: HTMLElement) =>
            element.matches('[disabled]:not([disabled="false"]), [aria-disabled="true"]');
        const pause = (ms: number) =>
            new Promise<void>(resolve => setTimeout(resolve, ms));
        async function waitFor<T>(
            read: () => T | null, message: string, panel?: Element,
        ): Promise<T> {
            while (Date.now() < request.expires) {
                // Opening the trust panel can await Firefox's UI update. Do not
                // require it to be open on the very first polling pass.
                guard(panel);
                const value = read();
                if (value !== null) return value;
                await pause(35);
            }
            throw new Error(message);
        }

        try {
            guard();
            if (icon.id !== "trust-icon-container") {
                throw new Error("Unexpected browser UI target. Nothing was cleared.");
            }
            icon.click();
            const popup = await waitFor(() => {
                const panel = doc.getElementById("trustpanel-popup");
                return panelIsOpen(panel) ? panel : null;
            }, "Trust panel did not open.");

            const clear = await waitFor(() => {
                const button = doc.getElementById("trustpanel-clear-cookies-button");
                return button && popup.contains(button) && visible(button)
                    ? button : null;
            }, "Clear cookies and site data was not available.", popup);
            guard(popup);
            if (disabled(clear)) throw new Error("No site data available to clear.");
            // This is a XUL toolbarbutton. Firefox opens its subview from
            // `command`, so invoke that native command directly.
            const command = clear as HTMLElement & { doCommand?: () => void };
            if (typeof command.doCommand === "function") command.doCommand();
            else clear.click();

            const confirm = await waitFor(() => {
                const view = doc.getElementById("trustpanel-clearcookiesView");
                const button = doc.getElementById("trustpanel-clear-cookie-clear");
                const switching = view?.closest("panelmultiview")?.hasAttribute("transitioning");
                return view?.getAttribute("visible") === "true" &&
                    popup.contains(view) && !switching &&
                    button && view.contains(button) && visible(button)
                    ? button : null;
            }, "Clear site data confirmation did not become ready.", popup);

            guard(popup);
            if (!confirm.isConnected || disabled(confirm) || !visible(confirm)) {
                throw new Error("Clear confirmation changed. Nothing was cleared.");
            }
            // Consume before the irreversible click: never automatically retry.
            icon.removeAttribute(requestAttribute);
            confirm.click();
            return "cleared";
        } finally {
            doc.removeEventListener("keydown", onKey, true);
            if (icon.getAttribute(runningAttribute) === request.token) {
                icon.removeAttribute(runningAttribute);
            }
        }
    }

    async function run(tabId: number): Promise<void> {
        if (busy) return;
        const origin = await glide.tabs.active();
        busy = true;
        let icon: Element | null = null;
        let raw = "";
        let cleared = false;
        const pause = (ms: number) =>
            new Promise<void>(resolve => setTimeout(resolve, ms));
        const panelOpen = () => {
            const panel = document.getElementById("trustpanel-popup") as
                (Element & { state?: string }) | null;
            return panel?.state === "open" || panel?.state === "showing" ||
                panel?.getAttribute("state") === "open" ||
                panel?.getAttribute("state") === "showing" ||
                panel?.getAttribute("panelopen") === "true" ||
                document.getElementById("trust-icon-container")?.hasAttribute("open") ||
                document.getElementById("identity-icon-box")?.hasAttribute("open") || false;
        };

        try {
            if (origin.id !== tabId) return;
            if (panelOpen()) {
                await glide.keys.send("<Esc>", { skip_mappings: true });
                for (let i = 0; i < 20 && panelOpen(); i++) await pause(35);
                if (panelOpen()) throw new Error("Trust panel did not close before tcc.");
            }
            const linkedPanel = document.querySelector(
                '.tabbrowser-tab[selected]:not([selected="false"])',
            )?.getAttribute("linkedpanel");
            icon = document.querySelector(selector);
            if (!icon || !linkedPanel) throw new Error("Could not identify the active tab.");
            const token = crypto.randomUUID();
            raw = JSON.stringify({ token, linkedPanel, expires: Date.now() + 8000 });
            icon.setAttribute(requestAttribute, raw);
            await pause(0); // Let Glide mirror the request onto the actual browser UI.

            await new Promise<"cleared">((resolve, reject) => {
                let done = false;
                const timer = setTimeout(() => {
                    if (done) return;
                    done = true;
                    reject(new Error("tcc timed out. Check whether the confirmation is still open."));
                }, 9000);
                try {
                    glide.hints.show({
                        location: "browser-ui",
                        selector,
                        auto_activate: true,
                        async action({ content }) {
                            try {
                                if (done) return;
                                const current = await glide.tabs.active();
                                if (current.id !== origin.id || current.url !== origin.url) {
                                    throw new Error("Tab or URL changed. Nothing was cleared.");
                                }
                                const value = await content.execute(activate);
                                if (!done) {
                                    done = true;
                                    clearTimeout(timer);
                                    resolve(value);
                                }
                            } catch (error) {
                                if (!done) {
                                    done = true;
                                    clearTimeout(timer);
                                    reject(error);
                                }
                            }
                        },
                    });
                } catch (error) {
                    done = true;
                    clearTimeout(timer);
                    reject(error);
                }
            });
            cleared = true;

            // Confirmation was clicked. Hard-reload as soon as Firefox dismisses
            // the panel, without an additional fixed delay. bypassCache is the
            // same reload <C-F5> and <leader>R use.
            for (let i = 0; i < 125 && panelOpen(); i++) await pause(16);
            if (panelOpen()) {
                console.warn("[tcc] Clear was activated, but the panel stayed open. Reload manually if needed.");
                return;
            }
            const current = await glide.tabs.active();
            if (current.id === origin.id && current.url === origin.url) {
                await browser.tabs.reload(origin.id, { bypassCache: true });
            }
            console.log("[tcc] Firefox's native Clear action activated.");
        } catch (error) {
            console.error("[tcc]", error);
            throw error;
        } finally {
            if (icon?.getAttribute(requestAttribute) === raw) {
                icon.removeAttribute(requestAttribute);
            }
            if (!cleared && panelOpen() &&
                (await glide.tabs.active().catch(() => null))?.id === origin.id) {
                await glide.keys.send("<Esc>", { skip_mappings: true }).catch(() => {});
            }
            busy = false;
        }
    }
    return { run };
})();

safeDel("normal", "tcc");
glide.keymaps.set("normal", "tcc", async ({ tab_id }) => {
    await clearCurrentSiteData.run(tab_id);
}, {
    description: "Clear current website cookies and site data",
});

//G. tb - Move current tab to bottom of tab list
//Source: ChatGPT

safeDel("normal", "tb");

glide.keymaps.set("normal", "tb", async ({ tab_id }) => {
    await browser.tabs.move(tab_id, { index: -1 });
}, {
    description: "Move current tab to bottom",
});

//H. tt - Move current tab to top of tab list
//Source: ChatGPT
//
// index 0 silently does nothing when any tab is pinned: Firefox will not
// place an unpinned tab before a pinned one, and it does not throw. The
// top of the unpinned list is the first index after the pinned tabs.
// Landing on that index also joins a tab group that starts there. Firefox
// has no way to disable that, so the tab is ungrouped afterwards. A tab at
// the group's leading edge stays put and ends up just above the group.

safeDel("normal", "tt");

glide.keymaps.set("normal", "tt", async ({ tab_id }) => {
    const tab = await browser.tabs.get(tab_id);
    const pinned = await browser.tabs.query({ currentWindow: true, pinned: true });
    const index = tab.pinned ? 0 : pinned.length;
    await browser.tabs.move(tab_id, { index });
    if (tab.pinned) return;

    const tabsApi = browser.tabs as typeof browser.tabs & {
        ungroup?: (tabIds: number | number[]) => Promise<void>;
    };
    if (!tabsApi.ungroup) return;
    const landed = await browser.tabs.get(tab_id) as browser.tabs.Tab & { groupId?: number };
    if (landed.groupId != null && landed.groupId !== -1) {
        await tabsApi.ungroup(tab_id);
    }
}, {
    description: "Move current tab to top",
});

//I. th — Put keyboard focus on the selected tab in Firefox's tab strip.
// The config document is a mirror, so focus the real browser UI through a
// hint action. Hint a visible toolbar button rather than the tab itself:
// the selected tab may have scrolled outside the visible sidebar.
safeDel("normal", "th");
glide.keymaps.set("normal", "th", () => {
    glide.hints.show({
        location: "browser-ui",
        selector: "#PanelUI-menu-button",
        auto_activate: true,
        async action({ content }) {
            await content.execute((anchor) => {
                const view = (anchor.ownerGlobal ?? anchor.ownerDocument.defaultView) as (Window & {
                    gBrowser?: {
                        moveTabForward(): void;
                        moveTabBackward(): void;
                        selectedBrowser?: { focus(): void };
                        tabContainer?: { ariaFocusedItem: unknown };
                    };
                    __glideTabMoveKeys?: boolean | ((event: KeyboardEvent) => void);
                    __glideTabMoveClick?: (event: MouseEvent) => void;
                    __glideTabMoveLegacy?: boolean;
                }) | null;
                if (!view) throw new Error("No browser window found.");

                // The ring is Firefox's tablist keyboard focus (ariaFocusedItem),
                // not the page focus, so blur alone leaves it up. A click then
                // moves that ring onto whatever tab you select.
                const leaveTabStrip = () => {
                    const tabs = view.gBrowser?.tabContainer;
                    if (tabs) tabs.ariaFocusedItem = null;
                    view.document.querySelectorAll(".tablist-keyboard-focus").forEach(el => {
                        el.classList.remove("tablist-keyboard-focus");
                    });
                    const active = view.document.activeElement as HTMLElement | null;
                    if (active?.closest(".tabbrowser-tab")) active.blur();
                    view.gBrowser?.selectedBrowser?.focus();
                };
                const tabStripArmed = () =>
                    view.gBrowser?.tabContainer?.ariaFocusedItem != null
                    || view.document.querySelector(".tablist-keyboard-focus") != null;

                // The first version of this listener cannot be removed. Keep it
                // for j/k, and do not move the tab a second time.
                if (view.__glideTabMoveKeys === true) view.__glideTabMoveLegacy = true;
                if (typeof view.__glideTabMoveKeys === "function") {
                    view.removeEventListener("keydown", view.__glideTabMoveKeys, true);
                }
                if (view.__glideTabMoveClick) {
                    view.removeEventListener("mousedown", view.__glideTabMoveClick, true);
                }

                const onKey = (event: KeyboardEvent) => {
                    if (!tabStripArmed()) return;
                    const plain = !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
                    if (plain && event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        leaveTabStrip();
                        return;
                    }
                    if (view.__glideTabMoveLegacy) return;
                    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;
                    if (event.code !== "KeyJ" && event.code !== "KeyK") return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.code === "KeyJ") view.gBrowser?.moveTabForward();
                    else view.gBrowser?.moveTabBackward();
                };
                const onClick = (event: MouseEvent) => {
                    if (event.button !== 0 || !tabStripArmed()) return;
                    const target = event.target;
                    if (!(target instanceof Element) || !target.closest(".tabbrowser-tab")) return;
                    // Firefox selects the tab, then puts the ring back. Clear it after.
                    view.setTimeout(leaveTabStrip, 0);
                };
                view.__glideTabMoveKeys = onKey;
                view.__glideTabMoveClick = onClick;
                view.addEventListener("keydown", onKey, true);
                view.addEventListener("mousedown", onClick, true);

                const tab = anchor.ownerDocument.querySelector<HTMLElement>(
                    '.tabbrowser-tab[selected]:not([selected="false"])',
                );
                if (!tab) throw new Error("No selected Firefox tab found.");
                tab.focus();
            });
        },
    });
}, {
    description: "Focus current tab in the tab sidebar",
});

//J. tr - Reopen the last closed tab
//Source: ChatGPT
glide.keymaps.set("normal", "tr", "tab_reopen", {
    description: "Reopen last closed tab",
});

//K. F / tf - Swap Glide's new-tab hint with the tab-strip hint.
// F hints tabs, tab groups, and the new-tab button.
// tf opens the hinted link in a new tab. It does not use newtab-click:
// that only sets target=_blank and clicks, so a page that calls
// window.open is blocked as a popup.
//Source: ChatGPT and Me
safeDel("normal", "tf");
safeDel("normal", "F");

glide.keymaps.set("normal", "F", () => {
    glide.hints.show({
        location: "browser-ui",
        selector: ".tabbrowser-tab, .tab-group-label, #tabs-newtab-button.toolbarbutton-1",
    });
}, {
    description: "Hint tabs, tab groups, and new tab button",
});

glide.keymaps.set("normal", "tf", () => {
    glide.hints.show({
        action: async ({ content }) => {
            const href = await content.execute((element) => {
                const link = (element.closest("a") ?? element) as HTMLAnchorElement;
                const url = link.href;
                if (!url || url.startsWith("javascript:")) return null;
                return url;
            });
            if (!href) return;

            const background = glide.prefs.get("browser.tabs.loadInBackground") !== false;
            await browser.tabs.create({ url: href, active: !background });
        },
    });
}, {
    description: "Follow a link in a new tab",
});

//L. <leader>N - Pick a Firefox container and open a new tab in it.
// Query on every invocation so renamed, added, and removed containers appear.
safeDel("normal", "<leader>N");
glide.keymaps.set("normal", "<leader>N", async ({ tab_id }) => {
    if (glide.prefs.get("privacy.userContext.enabled") === false) {
        throw new Error(
            "Container tabs are disabled. Set privacy.userContext.enabled to true in about:config.",
        );
    }

    const containers = await browser.contextualIdentities.query({});
    if (containers.length === 0) {
        throw new Error("No Firefox containers are available.");
    }

    const { windowId } = await browser.tabs.get(tab_id);
    await glide.commandline.show({
        title: "New container tab",
        options: containers.map(container => ({
            label: container.name,
            description: `${container.color} · ${container.icon}`,
            execute() {
                void browser.tabs.create({
                    windowId,
                    cookieStoreId: container.cookieStoreId,
                    active: true,
                }).catch(error => {
                    console.error("[tn] Could not open container tab:", error);
                });
            },
        })),
    });
}, {
    description: "Choose a container for a new tab",
});


//M. Insta-tab. One mapping on "3", not a key per letter.
// Registering 3a/33a made Which-Key list every key, and safeDel("33")
// (which deletes every mapping that starts with its argument) wiped the
// bind sequences, so 33j fell through as a count plus j.
// "3" then a key jumps. "3" then "3" then a key binds. The extra keys are
// read with keys.next_str(), which swallows them so they do not run as
// normal-mode commands. Escape cancels. Bindings are key to site root in
// <profile>/glide-insta-tab.json (the same URL gU navigates to:
// scheme, host, and port, path reset to "/"). Jump picks the most recently
// used open tab on that root, or opens the root if none are open.
// The key "3" can be bound with 333, but 33 is the bind prefix, so there
// is no jump chord for the key "3".
//Source: Grok

const tabShortcutFile = glide.path.join(
    glide.path.profile_dir,
    "glide-insta-tab.json",
);
let tabShortcutCache: Promise<Record<string, string>> | null = null;
let tabShortcutWrites: Promise<void> = Promise.resolve();

async function tabShortcutRead(): Promise<Record<string, string>> {
    if (!tabShortcutCache) {
        const pending = (async () => {
            if (!(await glide.fs.exists(tabShortcutFile))) return {};
            const raw = await glide.fs.read(tabShortcutFile, "utf8");
            let data: unknown;
            try {
                data = JSON.parse(raw);
            } catch {
                throw new Error("Insta-tab file is malformed; nothing was overwritten.");
            }
            if (!data || typeof data !== "object" ||
                (data as { version?: unknown }).version !== 1 ||
                typeof (data as { bindings?: unknown }).bindings !== "object" ||
                (data as { bindings: unknown }).bindings === null) {
                throw new Error("Insta-tab file has an unknown format; nothing was overwritten.");
            }
            const bindings = (data as { bindings: Record<string, unknown> }).bindings;
            const clean: Record<string, string> = {};
            for (const [key, url] of Object.entries(bindings)) {
                if (typeof url === "string" && url) clean[key] = url;
            }
            return clean;
        })();
        tabShortcutCache = pending;
        void pending.catch(() => {
            if (tabShortcutCache === pending) tabShortcutCache = null;
        });
    }
    return await tabShortcutCache;
}

async function tabShortcutList(): Promise<Record<string, string>> {
    await tabShortcutWrites;
    return { ...await tabShortcutRead() };
}

function tabShortcutChange(update: (bindings: Record<string, string>) => Record<string, string> | null): Promise<void> {
    const task = tabShortcutWrites.then(async () => {
        const previous = await tabShortcutRead();
        const next = update({ ...previous });
        if (!next) return;
        await glide.fs.write(tabShortcutFile, JSON.stringify({ version: 1, bindings: next }, null, 2));
        tabShortcutCache = Promise.resolve(next);
    });
    tabShortcutWrites = task.catch(() => {});
    return task;
}

// null means Escape (cancel). Anything else must be one typed character.
function tabShortcutKey(raw: string): string | null {
    if (raw === "<Esc>" || raw === "<Escape>" || raw === "<C-[>") return null;
    if (raw.length !== 1) throw new Error("Type a single key.");
    return raw.toLowerCase();
}

// Same root gU uses: keep scheme, host, and port, drop path, query, and hash.
function tabShortcutRoot(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        parsed.pathname = "/";
        parsed.search = "";
        parsed.hash = "";
        return parsed.toString();
    } catch {
        return null;
    }
}

function tabShortcutName(root: string): string {
    try {
        return new URL(root).hostname.replace(/^www\./, "");
    } catch {
        return root;
    }
}

// Enter runs the option and closes the prompt. Escape closes it without
// running the option, which leaves the old binding alone.
async function tabShortcutConfirmRemap(key: string, fromName: string, toName: string): Promise<boolean> {
    let accepted = false;
    try {
        await glide.commandline.show({
            title: `${key} is already mapped to "${fromName}". Remap it to "${toName}"?`,
            options: [{
                label: "Enter remaps. Escape cancels.",
                matches: () => true,
                execute() {
                    accepted = true;
                },
            }],
        });
    } catch {
        return false;
    }
    return accepted;
}

async function tabShortcutBind(tab_id: number, key: string): Promise<void> {
    const tab = await browser.tabs.get(tab_id);
    const root = tab.url ? tabShortcutRoot(tab.url) : null;
    if (!root) throw new Error("This tab has no bindable URL.");
    const existing = (await tabShortcutList())[key];
    if (existing) {
        const existingRoot = tabShortcutRoot(existing) ?? existing;
        if (existingRoot !== root) {
            const ok = await tabShortcutConfirmRemap(
                key,
                tabShortcutName(existingRoot),
                tabShortcutName(root),
            );
            if (!ok) return;
        }
    }
    await tabShortcutChange(bindings => {
        bindings[key] = root;
        return bindings;
    });
}

async function tabShortcutJump(key: string): Promise<void> {
    const stored = (await tabShortcutList())[key];
    if (!stored) {
        console.log(`No tab bound to ${key}.`);
        return;
    }
    const root = tabShortcutRoot(stored) ?? stored;

    const tabs = await browser.tabs.query({});
    const matches = tabs.filter(tab =>
        tab.id !== undefined && !!tab.url && tabShortcutRoot(tab.url) === root);
    if (matches.length) {
        const best = matches.reduce((a, b) =>
            (b.lastAccessed ?? 0) > (a.lastAccessed ?? 0) ? b : a,
        );
        await browser.tabs.update(best.id!, { active: true });
        if (best.windowId !== undefined) {
            await browser.windows.update(best.windowId, { focused: true });
        }
        return;
    }
    await browser.tabs.create({ url: root, active: true });
}

// One mapping. Do not also map "33" or "3" + letter: "33" would complete
// before the bind key, and safeDel("33") deletes every "33…" mapping.
safeDel("normal", "3");
glide.keymaps.set("normal", "3", async ({ tab_id }) => {
    const first = tabShortcutKey(await glide.keys.next_str());
    if (!first) return;
    if (first === "3") {
        const bindKey = tabShortcutKey(await glide.keys.next_str());
        if (!bindKey) return;
        await tabShortcutBind(tab_id, bindKey);
        return;
    }
    await tabShortcutJump(first);
}, { description: "Insta-tab: 3+key jumps, 33+key binds the current tab" });


//6. Search in a text field containing someone's first and last name for there full name, just their first and just their last
//Source: Me
glide.keymaps.set("normal", "2n", async () => {
    const delay = 1500;

    await glide.excmds.execute("mode_change insert");

    await glide.keys.send("<C-Backspace>");
    await glide.keys.send("<Backspace>");
    await glide.keys.send("<Enter>");
    await new Promise(resolve => setTimeout(resolve, delay));

    await glide.keys.send("<C-Backspace>");
    await glide.keys.send("<C-v>");
    await glide.keys.send("<C-Left>");
    await glide.keys.send("<C-Backspace>");
    await glide.keys.send("<Enter>");
    await new Promise(resolve => setTimeout(resolve, delay));

    await glide.keys.send("<C-a>");
    await glide.keys.send("<C-v>");
    await glide.keys.send("<Enter>");
}, {
    description: "Search full, first, and last name sequentially",
});


//7. Show hints only for Outlook Safe Links and copy the decoded URL with ys in normal mode.
glide.keymaps.set("normal", "ys", () => {
    glide.hints.show({
        selector: "a[href]",

        async pick({ hints, content }) {
            const elements = await content.map((element) => {
                const anchor = element as HTMLAnchorElement;
                const style = getComputedStyle(anchor);
                const rect = anchor.getBoundingClientRect();

                return {
                    href: anchor.href,
                    visible:
                        style.display !== "none" &&
                        style.visibility !== "hidden" &&
                        style.opacity !== "0" &&
                        rect.width > 0 &&
                        rect.height > 0,
                };
            });

            return hints.filter((_, index) => {
                const element = elements[index];

                return (
                    element?.visible === true &&
                    decodeSafeLinksURL(element.href) !== null
                );
            });
        },

        async action({ content }) {
            const href = await content.execute(
                (element) => (element as HTMLAnchorElement).href,
            );

            const decoded = decodeSafeLinksURL(href);

            if (decoded) {
                await navigator.clipboard.writeText(decoded);
            }
        },
    });
}, {
    description: "Hint yankable decoded Safelinks",
});


//8. Open the copied url in virustotal.com
//Source: ChatGPT (hardening: Me (claude-fable-5.1-max))
safeDel("normal", "1vo");

glide.keymaps.set("normal", "1vo", async () => {
    const url = await readClipboardURL();

    // Open VirusTotal. The URL is a query *parameter*, so it has to be
    // encoded - otherwise any ?, & or # in it breaks the search.
    await browser.tabs.create({
        url: `https://www.virustotal.com/gui/search?query=${encodeURIComponent(url)}`,
    });
}, {
    description: "Scan clipboard URL with VirusTotal",
});


//9. Open clipboard contents in a new tab
//Source: ChatGPT (hardening: Me (claude-fable-5.1-max))
safeDel("normal", "yo");

glide.keymaps.set("normal", "yo", async () => {
    const url = await readClipboardURL();

    await browser.tabs.create({
        url,
    });
}, {
    description: "Open clipboard URL in a new tab",
});


//No longer used
//Map Leader s to Shift F10 to open the browser context/autocorrect spelling menu
//Note: Only works on my Keycron C3 Pro, where I have F3 mapped to the macro Shift + F10, since <S-F10> doesn't work in glide for some reason
//Note to the Note: When the Glide is sent F3 from glide.keys.send, it doesn't count the Keycrons keybindings, since the physical keyboard isn't actually whats sending the keys qd.
//So just use F3 from the keyboard for now
//Source: Me and ChatGPT (To find the keybind)
//    glide.keymaps.set("normal", "<leader>s", async () => {
//      await glide.keys.send("<Apps>");
//    });

//10. Ask the OS to send Shift+F10 to Firefox's keyboard-focused element. Glide's
// synthesized key event reaches pages but may not open Firefox's native menu.
// On Linux, use the Wayland virtual keyboard or X11's XTEST input as appropriate.
async function sendNativeContextMenuKey(): Promise<void> {
    switch (glide.ctx.os) {
        case "win": {
            // PowerShell plus Add-Type takes 2-3 seconds. mshta starts faster
            // but flashes the busy cursor and exits before the key lands.
            // wscript //B has no window and SendKeys still reaches Firefox.
            const windowsDir = glide.env.get("WINDIR") ?? "C:\\Windows";
            const temp = glide.env.get("TEMP") ?? glide.env.get("TMP") ?? `${windowsDir}\\Temp`;
            const script = `${temp}\\glide-context-menu.vbs`;
            await glide.fs.write(script, 'CreateObject("WScript.Shell").SendKeys "+{F10}"\r\n');
            await glide.process.execute(`${windowsDir}\\System32\\wscript.exe`, [
                "//B",
                "//nologo",
                script,
            ]);
            return;
        }

        case "macosx":
            // System Events needs Accessibility permission. Firefox on macOS
            // may still ignore Shift+F10 because it has no native binding.
            await glide.process.execute("/usr/bin/osascript", [
                "-e",
                'tell application "System Events" to key code 109 using {shift down}',
            ]);
            return;

        case "linux": {
            const session = glide.env.get("XDG_SESSION_TYPE")?.toLowerCase();
            if (session === "wayland" ||
                (!session && glide.env.get("WAYLAND_DISPLAY"))) {
                await glide.process.execute("wtype", [
                    "-M", "shift", "-k", "F10", "-m", "shift",
                ]);
                return;
            }

            if (session === "x11" || glide.env.get("DISPLAY")) {
                await glide.process.execute("xdotool", [
                    "key", "--clearmodifiers", "Shift+F10",
                ]);
                return;
            }

            throw new Error("No Wayland or X11 display found for z.");
        }

        default:
            throw new Error("Native context-menu input is unsupported on this OS.");
    }
}

if (["win", "macosx", "linux"].includes(glide.ctx.os)) {
    safeDel("normal", "z");
    glide.keymaps.set("normal", "z", async () => {
        await sendNativeContextMenuKey();
    }, {
        description: "Open native context menu at keyboard focus",
    });
}


//11. Focus the largest scrollable element on the page.
// E is the next largest. Neither key is a Glide default.
//Source: ChatGPT (E: Grok)
glide.keymaps.set("normal", "e", ({ tab_id }) =>
    focusLargestScrollable(tab_id),
);
glide.keymaps.set("normal", "E", ({ tab_id }) =>
    focusLargestScrollable(tab_id, 2),
{
    description: "Focus the second largest scrollable element",
});

// ) moves to the next scrollable on the right. ( moves left.
// With nothing scrollable focused, ) starts at the far left and ( at the far right.
glide.keymaps.set("normal", ")", ({ tab_id }) =>
    focusScrollableSide(tab_id, 1),
{
    description: "Focus the next scrollable element to the right",
});
glide.keymaps.set("normal", "(", ({ tab_id }) =>
    focusScrollableSide(tab_id, -1),
{
    description: "Focus the next scrollable element to the left",
});

// j/k and Enter are taken over only while a custom list is focused.
// armPaneSelection() installs them, and leaves them alone the rest of the time.
async function paneItemCommand(
    tab_id: number,
    command: "move" | "open",
    direction = 0,
): Promise<boolean> {
    try {
        const results = await browser.scripting.executeScript({
            target: { tabId: tab_id, allFrames: true },
            func: (command: string, direction: number) => {
                if (!document.hasFocus()) return false;
                let active: Element | null = document.activeElement;
                while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
                let node: Node | null = active;
                let item: HTMLElement | null = null;
                while (node) {
                    if (node.nodeType === 1 && (node as HTMLElement).dataset.glideItem != null) {
                        item = node as HTMLElement;
                        break;
                    }
                    if (node.nodeType === 11) node = (node as ShadowRoot).host;
                    else node = node.parentNode;
                }
                if (!item) return false;

                let pane: HTMLElement | null = null;
                let cursor: Node | null = item;
                while (cursor) {
                    if (cursor.nodeType === 1 && (cursor as HTMLElement).hasAttribute("data-glide-scroll")) {
                        pane = cursor as HTMLElement;
                        break;
                    }
                    if (cursor.nodeType === 11) cursor = (cursor as ShadowRoot).host;
                    else cursor = cursor.parentNode;
                }
                if (!pane) return false;

                const items: HTMLElement[] = [];
                const walk = (root: ParentNode) => {
                    for (const child of root.querySelectorAll("*")) {
                        const element = child as HTMLElement;
                        if (element.dataset.glideItem != null) items.push(element);
                        if (element.shadowRoot) walk(element.shadowRoot);
                    }
                };
                walk(pane);
                items.sort((a, b) => Number(a.dataset.glideItem) - Number(b.dataset.glideItem));
                if (command === "open") {
                    item.style.removeProperty("outline");
                    item.style.removeProperty("outline-offset");
                    for (const entry of items) {
                        entry.style.removeProperty("outline");
                        entry.style.removeProperty("outline-offset");
                        entry.removeAttribute("data-glide-item");
                    }
                    item.click();
                    return true;
                }
                const index = items.indexOf(item);
                const next = items[index + direction];
                if (!next) return true;
                for (const entry of items) {
                    entry.style.removeProperty("outline");
                    entry.style.removeProperty("outline-offset");
                }
                next.style.setProperty("outline", "2px solid #0f6cbd", "important");
                next.style.setProperty("outline-offset", "-2px", "important");
                if (!next.hasAttribute("tabindex")) next.tabIndex = -1;
                next.scrollIntoView({ block: "nearest" });
                next.focus({ preventScroll: true });
                return true;
            },
            args: [command, direction],
        });
        return results.some(result => result.result === true);
    } catch {
        return false;
    }
}

//12. 1dn / 1di / 1dd - Insert a date stamp into the focused text field
//Source: Grok
//
// 1dn is the long stamp. 1di is M/D/YYYY plus the initials of the first
// two words of glide.g.my_name, like 12/8/2026-TB. 1dd is mm/dd/yyyy.
// All three go through insertDateStamp, so Excel is included for each.
// "type" inserts the stamp at the caret. "paste" copies it and presses
// Ctrl+V, which can open Firefox's one-item Paste menu on sites like Outlook.
// Other sites still require a focused text field. Excel's selected cell is
// not one, so there the stamp is typed into the cell instead.
const dateStampDelivery: "type" | "paste" = "type";

function requireMyName(): string {
    const name = glide.g.my_name?.trim();
    if (!name) throw new Error("Set glide.g.my_name in local.ts.");
    return name;
}

function dateAndNameStamp(): string {
    const now = new Date();
    const date = now.toLocaleDateString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
    });
    const time = now.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
    }).replace(/[\u202f\u00a0]/g, " ");
    return `${date} ${time}\n${requireMyName()} - `;
}

function shortDateStamp(): string {
    const words = requireMyName().split(/\s+/);
    const first = words[0]?.[0];
    const second = words[1]?.[0];
    if (!first || !second) {
        throw new Error("glide.g.my_name needs a first and last name.");
    }
    const date = new Date().toLocaleDateString("en-US", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
    });
    return `${date}-${(first + second).toUpperCase()}`;
}

function numericDateStamp(): string {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${month}/${day}/${now.getFullYear()}`;
}

async function focusedFieldIsEditable(tab_id: number): Promise<boolean> {
    return await glide.content.execute(() => {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return false;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            return !el.readOnly && !el.disabled;
        }
        return el instanceof HTMLElement && el.isContentEditable;
    }, { tab_id });
}

// A selected Excel cell is not an input. The grid usually lives in a
// frame, so the top document has no text field and no formula bar.
function urlIsExcel(url: string): boolean {
    let host = "";
    let path = "";
    try {
        const parsed = new URL(url);
        host = parsed.hostname.toLowerCase();
        path = (parsed.pathname + parsed.search).toLowerCase();
    } catch {
        return false;
    }
    if (
        host === "excel.office.com"
        || host === "excel.cloud.microsoft"
        || host.startsWith("excel.")
        || host.endsWith(".officeapps.live.com")
    ) {
        return true;
    }
    if (host.endsWith(".sharepoint.com") || host.endsWith(".sharepoint-df.com")) {
        return path.includes("/:x:/")
            || path.includes("doc.aspx")
            || path.includes(".xlsx")
            || path.includes(".xls");
    }
    return false;
}

async function excelCellIsSelected(tab_id: number): Promise<boolean> {
    const urls: string[] = [];
    try {
        urls.push(glide.ctx.url.href);
    } catch {
        // The mapping's tab may not be the active one.
    }
    try {
        const url = (await browser.tabs.get(tab_id)).url;
        if (url) urls.push(url);
    } catch {
        // tabs.get is unavailable.
    }
    if (urls.some(urlIsExcel)) return true;

    try {
        const frames = await browser.scripting.executeScript({
            target: { tabId: tab_id, allFrames: true },
            func: () => location.href,
        });
        return frames.some(frame => typeof frame.result === "string" && urlIsExcel(frame.result));
    } catch {
        return false;
    }
}

async function insertDateStamp(tab_id: number, stamp: string): Promise<void> {
    if (await focusedFieldIsEditable(tab_id)) {
        if (dateStampDelivery === "paste") {
            await navigator.clipboard.writeText(stamp);
            await glide.excmds.execute("mode_change insert");
            await glide.keys.send("<C-v>", { skip_mappings: true });
            return;
        }
        await insertText(tab_id, stamp);
        await glide.excmds.execute("mode_change insert");
        return;
    }
    if (await excelCellIsSelected(tab_id)) {
        await glide.excmds.execute("mode_change insert");
        // Alt+Enter keeps a second line inside the cell.
        await glide.keys.send(stamp.split("\n").join("<A-Enter>"), { skip_mappings: true });
        return;
    }
    throw new Error("No text field is focused.");
}

safeDel("normal", "1d");
glide.keymaps.set("normal", "1dn", async ({ tab_id }) => {
    await insertDateStamp(tab_id, dateAndNameStamp());
}, {
    description: "Insert the date and your name",
});
glide.keymaps.set("normal", "1di", async ({ tab_id }) => {
    await insertDateStamp(tab_id, shortDateStamp());
}, {
    description: "Insert the short date and your initials",
});
glide.keymaps.set("normal", "1dd", async ({ tab_id }) => {
    await insertDateStamp(tab_id, numericDateStamp());
}, {
    description: "Insert the date as mm/dd/yyyy",
});



//General Keybind Mapping/Re-mapping

// gi / gI. Glide's gI hints every "editable", including role=application,
// then picks the biggest offset box in the top frame only. That shell is
// usually the whole app, not a text field, and the editor is often in a
// frame. These mappings look for a real field in every frame and focus it.
//Source: Grok
safeDel("normal", "gi");
safeDel("normal", "gI");

// Runs in the page. "watch" remembers the last real text field. "largest"
// and "last" report a score. "focus-largest" / "focus-last" place the caret.
function textFieldAction(mode: string): number | boolean | null {
    const textTypes = new Set([
        "", "text", "search", "email", "url", "number", "password", "tel",
    ]);

    const isTextField = (element: Element): element is HTMLElement => {
        const node = element as HTMLElement;
        if (node.nodeType !== 1) return false;
        const field = node as HTMLInputElement;
        if (field.disabled || field.readOnly) return false;
        const name = node.nodeName.toUpperCase();
        if (name === "TEXTAREA") return true;
        if (name === "INPUT" || name === "HTML:INPUT") {
            return textTypes.has((field.type || "text").toLowerCase());
        }
        if ("isContentEditable" in node && node.isContentEditable) return true;
        const role = node.getAttribute("role");
        return role === "textbox" || role === "searchbox";
    };

    // A wrapping role=textbox that only holds an input should lose to that input.
    const isLeafField = (element: HTMLElement): boolean => {
        if (!isTextField(element)) return false;
        const name = element.nodeName.toUpperCase();
        if (name === "INPUT" || name === "TEXTAREA") return true;
        if ("isContentEditable" in element && element.isContentEditable) return true;
        return element.querySelector(
            "input, textarea, [contenteditable='true'], [contenteditable='plaintext-only']",
        ) == null;
    };

    const shown = (element: HTMLElement): boolean => {
        if (element.getAttribute("aria-hidden") === "true") return false;
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") return false;
        return true;
    };

    const visibleArea = (element: HTMLElement): number => {
        if (!shown(element)) return 0;
        const rect = element.getBoundingClientRect();
        const width = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
        const height = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
        if (width <= 1 || height <= 1) return 0;
        return width * height;
    };

    // TipTap/ProseMirror (grok.com) often gives the editor itself no box.
    // The visible shell is the parent. Use that area, but never the page.
    const fieldArea = (element: HTMLElement): number => {
        const own = visibleArea(element);
        if (own > 0) return own;
        let parent = element.parentElement;
        for (let i = 0; i < 4 && parent; i++) {
            if (parent === document.body || parent === document.documentElement) break;
            const area = visibleArea(parent);
            if (area > 0) return area;
            parent = parent.parentElement;
        }
        return 0;
    };

    const isComposer = (element: HTMLElement): boolean => {
        if (element.matches(
            ".ProseMirror, .tiptap, [data-lexical-editor='true'], [data-testid='chat-input'], [data-testid*='compose']",
        )) return true;
        if (element.closest("[data-testid='chat-input'], [data-testid*='composer'], [data-slot='composer-host']")) {
            return true;
        }
        const label = (element.getAttribute("aria-label") || "").toLowerCase();
        return label.includes("ask") || label.includes("message") || label.includes("prompt");
    };

    const walk = (root: ParentNode, visit: (element: HTMLElement) => void) => {
        for (const node of root.querySelectorAll("*")) {
            const element = node as HTMLElement;
            visit(element);
            if (element.shadowRoot) walk(element.shadowRoot, visit);
        }
    };

    const biggest = (): HTMLElement | null => {
        let best: HTMLElement | null = null;
        let bestScore = 0;
        walk(document, element => {
            if (!isLeafField(element)) return;
            const area = fieldArea(element);
            if (area <= 0) return;
            // A real composer beats a bigger contenteditable that is not the input.
            const score = area + (isComposer(element) ? 1_000_000_000 : 0);
            if (score > bestScore) {
                best = element;
                bestScore = score;
            }
        });
        return best;
    };

    const page = window as Window & {
        __glideLastTextWatch?: boolean;
        __glideLastText?: { element: HTMLElement; stamp: number };
    };
    if (!page.__glideLastTextWatch) {
        page.__glideLastTextWatch = true;
        document.addEventListener("focusin", event => {
            const target = event.target as Element | null;
            if (!target || !isTextField(target)) return;
            page.__glideLastText = { element: target, stamp: Date.now() };
        }, true);
    }

    const saved = () => {
        const last = page.__glideLastText;
        if (!last || !last.element.isConnected || !isTextField(last.element)) return null;
        return last;
    };

    const activate = (element: HTMLElement) => {
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
        const editor = (element as HTMLElement & {
            editor?: { commands?: { focus?: (pos?: string) => boolean } };
        }).editor;
        if (editor?.commands?.focus) {
            editor.commands.focus("end");
            return;
        }
        element.focus();
        if ("isContentEditable" in element && element.isContentEditable) {
            const selection = window.getSelection();
            if (selection) {
                const range = document.createRange();
                range.selectNodeContents(element);
                range.collapse(false);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        }
        const rect = element.getBoundingClientRect();
        const point = {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + Math.min(24, Math.max(rect.width / 2, 0)),
            clientY: rect.top + Math.min(16, Math.max(rect.height / 2, 0)),
            view: window,
        };
        element.dispatchEvent(new MouseEvent("mousedown", point));
        element.dispatchEvent(new MouseEvent("mouseup", point));
        element.dispatchEvent(new MouseEvent("click", point));
    };

    if (mode === "watch") return true;
    if (mode === "largest") {
        const element = biggest();
        return element ? fieldArea(element) : null;
    }
    if (mode === "focus-largest") {
        const element = biggest();
        if (!element) return false;
        activate(element);
        return true;
    }
    if (mode === "last") return saved()?.stamp ?? null;
    if (mode === "focus-last") {
        const last = saved();
        if (!last) return false;
        activate(last.element);
        return true;
    }
    return null;
}

async function textFieldFrames(
    tabId: number,
    mode: string,
    frameId?: number,
): Promise<Array<{ frameId: number; result?: number | boolean | null }>> {
    const target = frameId == null
        ? { tabId, allFrames: true as const }
        : { tabId, frameIds: [frameId] };
    const results = await browser.scripting.executeScript({
        target,
        func: textFieldAction,
        args: [mode],
    });
    return results.map(result => ({
        frameId: result.frameId ?? 0,
        result: result.result as number | boolean | null | undefined,
    }));
}

async function watchTextFields(tabId: number): Promise<void> {
    try {
        await textFieldFrames(tabId, "watch");
    } catch {
        // Restricted pages have no script access.
    }
}

async function focusLargestTextField(tabId: number): Promise<boolean | "hint"> {
    try {
        const frames = await textFieldFrames(tabId, "largest");
        let winner: { frameId: number; area: number } | null = null;
        for (const frame of frames) {
            const area = typeof frame.result === "number" ? frame.result : 0;
            if (area > 0 && (!winner || area > winner.area)) {
                winner = { frameId: frame.frameId, area };
            }
        }
        if (!winner) return false;
        const focused = await textFieldFrames(tabId, "focus-largest", winner.frameId);
        return focused.some(frame => frame.result === true);
    } catch {
        // resource:// and other privileged pages reject scripting, but Glide's
        // own hint actor can still see the field. The mappings search box is
        // one of those.
        focusLargestEditableByHint();
        return "hint";
    }
}

function focusLargestEditableByHint(): void {
    glide.hints.show({
        auto_activate: true,
        editable: true,
        pick: async ({ hints, content }) => {
            if (!hints.length) return [];
            const areas = await content.map(
                (element) => element.offsetWidth * element.offsetHeight,
            );
            let biggest = hints[0];
            let biggestArea = areas[0] ?? -1;
            for (let i = 1; i < hints.length; i++) {
                const area = areas[i] ?? -1;
                const hint = hints[i];
                if (hint && area > biggestArea) {
                    biggest = hint;
                    biggestArea = area;
                }
            }
            return biggest ? [biggest] : [];
        },
    });
}

async function focusLastTextField(tabId: number): Promise<boolean | "hint"> {
    try {
        const frames = await textFieldFrames(tabId, "last");
        let winner: { frameId: number; stamp: number } | null = null;
        for (const frame of frames) {
            const stamp = typeof frame.result === "number" ? frame.result : 0;
            if (stamp > 0 && (!winner || stamp > winner.stamp)) {
                winner = { frameId: frame.frameId, stamp };
            }
        }
        if (!winner) return focusLargestTextField(tabId);
        const focused = await textFieldFrames(tabId, "focus-last", winner.frameId);
        if (focused.some(frame => frame.result === true)) return true;
        return focusLargestTextField(tabId);
    } catch {
        focusLargestEditableByHint();
        return "hint";
    }
}

glide.autocmds.create("UrlEnter", /./, ({ tab_id }) => {
    void watchTextFields(tab_id);
});
void browser.tabs.query({}).then(tabs => {
    for (const tab of tabs) {
        if (tab.id != null) void watchTextFields(tab.id);
    }
}).catch(() => {});

glide.keymaps.set("normal", "gi", async ({ tab_id }) => {
    try {
        const focused = await focusLargestTextField(tab_id);
        if (focused === "hint") return;
        if (!focused) {
            console.log("No hints found");
            return;
        }
        await glide.excmds.execute("mode_change insert");
    } catch (error) {
        console.error("[gi]", error);
        console.log("No hints found");
    }
}, {
    description: "Focus the largest text field",
});

glide.keymaps.set("normal", "gI", async ({ tab_id }) => {
    try {
        const focused = await focusLastTextField(tab_id);
        if (focused === "hint") return;
        if (!focused) {
            console.log("No hints found");
            return;
        }
        await glide.excmds.execute("mode_change insert");
    } catch (error) {
        console.error("[gI]", error);
        console.log("No hints found");
    }
}, {
    description: "Focus the last text field",
});

// gr goes to the registrable domain. gU keeps the full host
// (apps.apple.com stays apps.apple.com). gr drops the subdomain
// (apps.apple.com becomes apple.com). Multi-part suffixes such as
// co.uk are kept, so shop.example.co.uk becomes example.co.uk.
const registrableSuffixes = [
    "ac.uk", "co.id", "co.il", "co.in", "co.jp", "co.kr", "co.nz",
    "co.uk", "co.za", "com.ar", "com.au", "com.br", "com.cn", "com.hk",
    "com.mx", "com.sg", "com.tr", "com.tw", "gov.uk", "net.au", "org.au",
    "org.uk",
].sort((a, b) => b.split(".").length - a.split(".").length);

function registrableHost(hostname: string): string | null {
    const host = hostname.toLowerCase().replace(/\.$/, "");
    if (!host) return null;
    if (host === "localhost" || host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
        return host;
    }
    const labels = host.split(".").filter(Boolean);
    if (labels.length < 2) return host;
    let suffixLen = 1;
    for (const suffix of registrableSuffixes) {
        const parts = suffix.split(".");
        if (labels.length > parts.length && host.endsWith("." + suffix)) {
            suffixLen = parts.length;
            break;
        }
    }
    return labels.slice(-(suffixLen + 1)).join(".");
}

function registrableRoot(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        const host = registrableHost(parsed.hostname);
        if (!host) return null;
        if (
            parsed.hostname.toLowerCase() === host
            && (parsed.pathname === "/" || parsed.pathname === "")
            && !parsed.search
            && !parsed.hash
        ) {
            return null;
        }
        parsed.hostname = host;
        parsed.pathname = "/";
        parsed.search = "";
        parsed.hash = "";
        return parsed.toString();
    } catch {
        return null;
    }
}

safeDel("normal", "gr");
glide.keymaps.set("normal", "gr", async ({ tab_id }) => {
    let url = "";
    try {
        url = (await browser.tabs.get(tab_id)).url ?? "";
    } catch {
        try {
            url = glide.ctx.url.href;
        } catch {
            return;
        }
    }
    const next = registrableRoot(url);
    if (!next) return;
    await browser.tabs.update(tab_id, { url: next });
}, {
    description: "Go to the registrable domain",
});

//Re-map Alt h and l to leader h and leader l
//Source: pretty much the official docs, since I gave them to ChatGPT and it just replaced what I wanted with what they had as an example
//1. Remove old Alt h and l mappings
safeDel("normal", "<A-h>");
safeDel("normal", "<A-l>");
//2. Add new leader h and l mappings
glide.keymaps.set("normal", "<leader>h", "back", {
    description: "Go back in history",
});
glide.keymaps.set("normal", "<leader>l", "forward", {
    description: "Go forward in history",
});

//Re-map <C-o> and <C-i> to <leader>o and <leader>i
//Source: Me qc (list: Grok)
//
// Glide's jumplist only stores a tab id and calls tabs.update. That
// activates a tab inside its own window but leaves the window behind,
// so a jump into a mini window or a new window looks like a no-op and
// the next press skips a stop. It also drops the tab you started on,
// and a missed activation event can swallow the next real switch.
// This list remembers the window too, records the tab you came from,
// and focuses that window on the way back.
//1. Remove og <C-o> and <C-i> mapping
safeDel("normal", "<C-o>");
safeDel("normal", "<C-i>");

type JumpEntry = { tabId: number; windowId: number };
type JumpList = {
    entries: JumpEntry[];
    index: number;
    jumping: boolean;
    focusTimer?: ReturnType<typeof setTimeout>;
    onActivated?: (info: { tabId: number; windowId: number; previousTabId?: number }) => void;
    onFocusChanged?: (windowId: number) => void;
};

const jumpList: JumpList = ((globalThis as typeof globalThis & { __glideJumpList?: JumpList }).__glideJumpList ??= {
    entries: [],
    index: -1,
    jumping: false,
});

function jumpMax(): number {
    const max = (glide.o as { jumplist_max_entries?: number }).jumplist_max_entries;
    return typeof max === "number" && max > 0 ? max : 100;
}

function jumpNote(tabId: number, windowId: number): void {
    if (jumpList.jumping) return;
    const current = jumpList.entries[jumpList.index];
    if (current?.tabId === tabId) {
        current.windowId = windowId;
        return;
    }
    if (jumpList.index < jumpList.entries.length - 1) {
        jumpList.entries.splice(jumpList.index + 1);
    }
    jumpList.entries.push({ tabId, windowId });
    jumpList.index = jumpList.entries.length - 1;
    const max = jumpMax();
    if (jumpList.entries.length > max) {
        const overflow = jumpList.entries.length - max;
        jumpList.entries.splice(0, overflow);
        jumpList.index -= overflow;
    }
}

if (jumpList.onActivated) browser.tabs.onActivated.removeListener(jumpList.onActivated);
jumpList.onActivated = info => {
    if (jumpList.entries.length === 0 && info.previousTabId != null && info.previousTabId !== info.tabId) {
        jumpList.entries.push({ tabId: info.previousTabId, windowId: info.windowId });
        jumpList.index = 0;
    }
    jumpNote(info.tabId, info.windowId);
};
browser.tabs.onActivated.addListener(jumpList.onActivated);

// Clicking a window that is already showing its tab does not activate
// a tab, so onActivated never fires. Record it once the click settles,
// after any tab activation from the same click has already been stored.
if (jumpList.onFocusChanged) browser.windows.onFocusChanged.removeListener(jumpList.onFocusChanged);
jumpList.onFocusChanged = windowId => {
    if (windowId === browser.windows.WINDOW_ID_NONE || jumpList.jumping) return;
    clearTimeout(jumpList.focusTimer);
    jumpList.focusTimer = setTimeout(() => {
        if (jumpList.jumping) return;
        void browser.tabs.query({ active: true, windowId }).then(tabs => {
            const tab = tabs[0];
            if (tab?.id != null) jumpNote(tab.id, windowId);
        }).catch(() => undefined);
    }, 50);
};
browser.windows.onFocusChanged.addListener(jumpList.onFocusChanged);

if (jumpList.entries.length === 0) {
    void browser.tabs.query({ active: true, currentWindow: true }).then(tabs => {
        const tab = tabs[0];
        if (!tab?.id || jumpList.entries.length !== 0) return;
        jumpList.entries.push({ tabId: tab.id, windowId: tab.windowId ?? 0 });
        jumpList.index = 0;
    }).catch(() => undefined);
}

async function jumpTo(entry: JumpEntry): Promise<boolean> {
    const tab = await browser.tabs.get(entry.tabId).catch(() => null);
    if (!tab?.id) return false;
    jumpList.jumping = true;
    clearTimeout(jumpList.focusTimer);
    try {
        const windowId = tab.windowId ?? entry.windowId;
        if (windowId != null) {
            await browser.windows.update(windowId, { focused: true }).catch(() => undefined);
        }
        if (!tab.active) await browser.tabs.update(tab.id, { active: true });
        return true;
    } finally {
        setTimeout(() => {
            jumpList.jumping = false;
        }, 200);
    }
}

async function jumpMove(delta: number): Promise<void> {
    if (!jumpList.entries.length) return;
    while (true) {
        const next = jumpList.index + delta;
        if (next < 0 || next >= jumpList.entries.length) return;
        jumpList.index = next;
        const entry = jumpList.entries[next];
        if (entry && await jumpTo(entry)) return;
    }
}

// Alt+o / Alt+i jump the tab list. Bound in insert as well as normal so
// they work while typing. Leader is normal-mode only, which is why these
// moved off <leader>o / <leader>i.
safeDel("normal", "<leader>o");
safeDel("normal", "<leader>i");
glide.keymaps.set(["normal", "insert"], "<A-o>", () => {
    void jumpMove(-1);
}, {
    description: "Jump back in jumplist",
});
glide.keymaps.set(["normal", "insert"], "<A-i>", () => {
    void jumpMove(1);
}, {
    description: "Jump forward in jumplist",
});

//Make so just + and - by themselves adjust zoom level in normal mode
//Source: Me
//1. Set = and - to Ctrl + and Ctrl Shift _ in normal mode
//Note: It apears that "-" cannot be used in <C-->, and there is not an alias listed in the docs that I could see. (<C-"-"> also does not work)
glide.keymaps.set("normal", "=", async () => {
    await glide.keys.send("<C-=>");
}, {
    description: "Zoom in",
});

glide.keymaps.set("normal", "-", async () => {
    await glide.keys.send("<C-S-_>");
}, {
    description: "Zoom out",
});

//Map yl to yank the current tab URL to clipboard
//Source: Me
glide.keymaps.set("normal", "yl", "url_yank", {
    description: "Yank current tab URL",
});

// Re-copy the live clipboard. navigator.clipboard.readText() returns the
// last text Firefox wrote, which is why yc kept restoring yesterday's test.
// A real paste does not: Ctrl+V into an editor reads the system clipboard.
// yc pastes into a throwaway box, then writes that text back.
async function removeYankField(tab_id: number): Promise<void> {
    await glide.content.execute(() => {
        document.querySelector("textarea[data-glide-yc]")?.remove();
        const previous = document.querySelector("[data-glide-yc-prev]");
        if (previous instanceof HTMLElement) {
            previous.removeAttribute("data-glide-yc-prev");
            previous.focus();
        }
    }, { tab_id });
}

glide.keymaps.set("normal", "yc", async ({ tab_id }) => {
    try {
        await glide.content.execute(() => {
            document.querySelector("textarea[data-glide-yc]")?.remove();
            document.querySelector("[data-glide-yc-prev]")?.removeAttribute("data-glide-yc-prev");
            const previous = document.activeElement;
            if (
                previous instanceof HTMLElement &&
                previous !== document.body &&
                previous !== document.documentElement
            ) {
                previous.setAttribute("data-glide-yc-prev", "1");
            }
            const field = document.createElement("textarea");
            field.setAttribute("data-glide-yc", "1");
            field.setAttribute("aria-hidden", "true");
            field.style.setProperty("position", "fixed", "important");
            field.style.setProperty("top", "0", "important");
            field.style.setProperty("left", "0", "important");
            field.style.setProperty("width", "1px", "important");
            field.style.setProperty("height", "1px", "important");
            field.style.setProperty("opacity", "0", "important");
            field.style.setProperty("z-index", "2147483647", "important");
            (document.body ?? document.documentElement).appendChild(field);
            field.focus();
        }, { tab_id });

        await glide.keys.send("<C-v>", { skip_mappings: true });

        let text = "";
        for (let i = 0; i < 20; i++) {
            text = await glide.content.execute(() => {
                const field = document.querySelector("textarea[data-glide-yc]");
                return field instanceof HTMLTextAreaElement ? field.value : "";
            }, { tab_id });
            if (text) break;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (!text) glideError("Clipboard is empty.");
        await navigator.clipboard.writeText(text);
    } finally {
        await removeYankField(tab_id);
        await glide.excmds.execute("mode_change normal");
    }
}, {
    description: "Re-copy the live system clipboard",
});

//Map <leader> + p in normal mode to toggle pin tab
//Source: Me
safeDel("normal", "<A-p>");
glide.keymaps.set("normal", "<leader>p", "tab_pin_toggle", {
    description: "Toggle pin on current tab",
});

//Map u in normal mode to Ctrl + z
safeDel("normal", "u");
glide.keymaps.set("normal", "u", async () => {
    await glide.keys.send("<C-z>");
}, {
    description: "Undo",
});

//Map leader + n to new tab
//Source: Me
glide.keymaps.set("normal", "<leader>n", "tab_new", {
    description: "Open a new tab",
});

//Map leader + c to reload config
//Source: Me
glide.keymaps.set("normal", "<leader>c", "config_reload", {
    description: "Reload Glide config",
});

//Map leader + C to edit config
//Source: Me
glide.keymaps.set("normal", "<leader>C", "config_edit", {
    description: "Edit Glide config",
});

// Ctrl+L focuses Firefox's URL bar and enters Glide insert mode.
// Make's sure insert mode is entered when the url bar is focused with C-l
safeDel("normal", "<C-l>");
glide.keymaps.set("normal", "<C-l>", async () => {
    await glide.keys.send("<C-l>", { skip_mappings: true });
    await glide.excmds.execute("mode_change insert");
}, {
    description: "Focus URL bar in Insert mode",
});



//Per Website Settings

//1. Websites to Ignore
//
// NOTE: the mode change for these now lives inside the Insert-Preferred
// UrlEnter handler below, which is the single owner of site-default modes.
//
// The old standalone autocmd here had two problems:
//   1. Its regex was unanchored, so ANY url merely *containing* one of these
//      strings (a search query, a Tailscale machine list...) switched the
//      whole window into ignore mode.
//   2. It relied on a cleanup function to restore normal mode. Glide only
//      registers an autocmd cleanup after the callback resolves and runs it
//      at the start of the *next* UrlEnter, so two quick URL changes could
//      attach the cleanup to the wrong buffer, leaving the window stuck in
//      ignore mode - and ignore mode is deliberately sticky (it survives tab
//      switches and focus changes) until <S-Esc> or a config reload.
const ignoreSites: string[] = [
    "10.0.1.108",
    "100.124.253.95",
    "vim-editor-online.vercel.app",
    "console.tailscale.com/admin/machines/ssh-reauth-complete"
];


//2. Websites to make Insert the default on
const insertSites: string[] = [
    "app.super-productivity.com",
    "youtube.com",
];


//──────────────────────────────────────────────────────────────
// Insert-Preferred Sites
//──────────────────────────────────────────────────────────────
//
// Websites where Insert is the preferred/default Glide mode.
//
// Behavior:
//
//     Enter site
//         → Insert
//
//     Insert → Esc
//         → Temporary Normal
//
//     Persistent Normal commands
//         → Persistent Normal
//
//     Other completed commands from Temporary Normal
//         → Insert
//
//     Persistent Normal
//         → remains Normal until Insert is entered again
//
//     Insert → Normal because of page focus/click/etc.
//         → immediately return to Insert
//
//     Temporary Normal → f → select hint
//         → Insert
//
//     Temporary Normal → f → Esc
//         → return to previous Normal state
//
// There is intentionally NO Esc Esc → Persistent Normal feature.
//
// Super Productivity-specific Enter/Esc behavior belongs in its
// own Custom Site section.
//──────────────────────────────────────────────────────────────


// These commands intentionally make Normal mode persistent.
const persistentNormalCommands = new Set([
    "b",
    "w",
    "h",
    "j",
    "k",
    "l",
    "e",
    "E",
    "(",
    ")",
    "=",
    "-",
    "u",
]);


// These enter another Glide mode.
// Do not treat them as ordinary completed Normal commands.
const transientNormalCommands = new Set([
    "f",
    "/",
    "?",
    ":",
]);


type InsertPreferredState =
    | "insert"
    | "temporary-normal"
    | "persistent-normal";


let insertPreferredSite = false;

let insertPreferredState: InsertPreferredState =
    "insert";


// True only when WE intentionally asked Glide to leave Insert
// because the user pressed Escape.
//
// This lets ModeChanged distinguish:
//
//     intentional Esc
//
// from:
//
//     page focus/click/etc. causing Insert → Normal
//
let pendingInsertEscape = false;


// Remember which Normal state existed underneath a transient
// mode such as hints, search, or command line.
let transientReturnState:
    | "temporary-normal"
    | "persistent-normal"
    | null = null;


// Used to distinguish:
//
//     f → Esc
//
// from:
//
//     f → select hint
//
let hintEscapePressed = false;


// True only while the mode owner below has put the window into ignore mode
// for a matching ignore site. A *manual* <S-Esc> ignore leaves this false,
// so it is never undone by a tab switch (ignore is sticky by design).
let appliedIgnoreMode = false;


//──────────────────────────────────────────────────────────────
// URL helpers
//──────────────────────────────────────────────────────────────

function insertPreferredHostnameMatches(
    url: string,
): boolean {
    try {
        const hostname =
            new URL(url).hostname.toLowerCase();

        return insertSites.some((site) => {
            const host = site
                .replace(/^https?:\/\//, "")
                .replace(/\/.*$/, "")
                .toLowerCase();

            return (
                hostname === host ||
                hostname.endsWith(`.${host}`)
            );
        });
    } catch {
        return false;
    }
}


// Match either a hostname (including subdomains) or a hostname + path prefix.
// Examples:
//     10.0.1.108
//     console.tailscale.com/admin/machines/ssh-reauth-complete
//
// Anchored on the hostname, unlike the old `url.includes(site)`, so a URL
// that merely *mentions* one of these strings no longer matches.
function siteEntryMatches(
    urlString: string,
    entry: string,
): boolean {
    try {
        const url = new URL(urlString);
        const normalizedEntry = entry
            .replace(/^https?:\/\//, "")
            .replace(/\/+$/, "")
            .toLowerCase();

        const slashIndex = normalizedEntry.indexOf("/");
        const entryHost =
            slashIndex === -1
                ? normalizedEntry
                : normalizedEntry.slice(0, slashIndex);
        const entryPath =
            slashIndex === -1
                ? ""
                : `/${normalizedEntry.slice(slashIndex + 1)}`;

        const hostname = url.hostname.toLowerCase();
        const hostMatches =
            hostname === entryHost ||
            hostname.endsWith(`.${entryHost}`);

        if (!hostMatches) {
            return false;
        }

        if (!entryPath) {
            return true;
        }

        return (
            url.pathname === entryPath ||
            url.pathname.startsWith(`${entryPath}/`)
        );
    } catch {
        return false;
    }
}


function ignoredSiteMatches(
    url: string,
): boolean {
    return ignoreSites.some((site) =>
        siteEntryMatches(url, site)
    );
}


//──────────────────────────────────────────────────────────────
// Intentional Insert → Temporary Normal
//──────────────────────────────────────────────────────────────
//
// Anything that intentionally wants Escape to leave Insert
// should call this helper.
//
// Super Productivity's site-specific Esc mapping also calls this
// for its ordinary Escape path.
//──────────────────────────────────────────────────────────────

async function insertPreferredEscape(): Promise<void> {
    if (insertPreferredSite) {
        pendingInsertEscape = true;
    }

    await glide.excmds.execute(
        "mode_change normal",
    );
}


// Ordinary Insert-mode Escape.
//
// Super Productivity overrides this with its buffer-local mapping
// on that site.
glide.keymaps.set(
    "insert",
    "<Esc>",
    async () => {
        await insertPreferredEscape();
    },
    {
        description: "Exit Insert mode to Normal mode",
    },
);


//──────────────────────────────────────────────────────────────
// URL changes - the single owner of site-default modes
//──────────────────────────────────────────────────────────────
//
// UrlEnter also fires when switching tabs, so this one handler is
// enough: it applies ignore/insert for matching sites and - crucially -
// undoes its OWN previous mode when you leave such a site. No cleanup
// functions, so there is no late-cleanup race to leave the window stuck.
//
// The pattern is /./ (not ^https?) so that leaving an insert/ignore site
// for e.g. about:newtab still restores normal mode.
//──────────────────────────────────────────────────────────────

glide.autocmds.create(
    "UrlEnter",
    /./,
    async ({ url }) => {
        const wasInsertPreferredSite = insertPreferredSite;

        pendingInsertEscape = false;
        transientReturnState = null;
        hintEscapePressed = false;
        insertPreferredState = "insert";

        // Ignore sites always take priority.
        if (ignoredSiteMatches(url)) {
            insertPreferredSite = false;
            appliedIgnoreMode = true;

            if (glide.ctx.mode !== "ignore") {
                await glide.excmds.execute(
                    "mode_change ignore",
                );
            }

            return;
        }

        // Leaving an ignore site WE switched into ignore mode:
        // restore normal. A manual <S-Esc> ignore has
        // appliedIgnoreMode === false and is deliberately left
        // alone - Glide keeps ignore sticky on purpose.
        if (appliedIgnoreMode) {
            appliedIgnoreMode = false;

            if (glide.ctx.mode === "ignore") {
                await glide.excmds.execute(
                    "mode_change normal",
                );
            }
        }

        insertPreferredSite =
            insertPreferredHostnameMatches(url);

        if (!insertPreferredSite) {
            // Leaving an Insert-Preferred site. Nothing else restores
            // Normal any more (the old cleanup autocmd is gone), so
            // same-tab navigation away from e.g. YouTube would otherwise
            // leave the window in Insert forever - which makes 1u / j / f
            // all silently dead on the new page.
            if (
                wasInsertPreferredSite &&
                glide.ctx.mode === "insert"
            ) {
                await glide.excmds.execute(
                    "mode_change normal",
                );
            }

            return;
        }

        await glide.excmds.execute(
            "mode_change insert",
        );
    },
);


//──────────────────────────────────────────────────────────────
// Mode changes
//──────────────────────────────────────────────────────────────

glide.autocmds.create(
    "ModeChanged",
    "*",
    async ({
        old_mode,
        new_mode,
    }) => {
        if (
            !insertPreferredSite ||
            old_mode === new_mode
        ) {
            return;
        }

        //──────────────────────────────────────────────────────
        // Insert → Normal
        //──────────────────────────────────────────────────────
        //
        // Intentional Esc:
        //     allow Temporary Normal.
        //
        // Anything else:
        //     Insert is preferred, so restore Insert.
        //──────────────────────────────────────────────────────

        if (
            old_mode === "insert" &&
            new_mode === "normal"
        ) {
            if (pendingInsertEscape) {
                pendingInsertEscape = false;

                insertPreferredState =
                    "temporary-normal";

                transientReturnState = null;
                hintEscapePressed = false;

                return;
            }

            // Focus/click/etc. knocked Glide out of Insert.
            // Insert is preferred, so restore it.
            insertPreferredState = "insert";

            await glide.excmds.execute(
                "mode_change insert",
            );

            return;
        }

        //──────────────────────────────────────────────────────
        // Normal → Insert
        //──────────────────────────────────────────────────────
        //
        // Actually entering Insert ends Persistent Normal.
        //──────────────────────────────────────────────────────

        if (
            old_mode === "normal" &&
            new_mode === "insert"
        ) {
            pendingInsertEscape = false;
            transientReturnState = null;
            hintEscapePressed = false;

            insertPreferredState = "insert";

            return;
        }

        //──────────────────────────────────────────────────────
        // Normal → Hint
        //──────────────────────────────────────────────────────

        if (
            old_mode === "normal" &&
            new_mode === "hint"
        ) {
            hintEscapePressed = false;

            transientReturnState =
                insertPreferredState ===
                    "persistent-normal"
                    ? "persistent-normal"
                    : "temporary-normal";

            return;
        }

        //──────────────────────────────────────────────────────
        // Hint → Normal
        //──────────────────────────────────────────────────────
        //
        // Hint cancelled:
        //     restore the Normal state underneath hints.
        //
        // Hint selected:
        //     action is complete → Insert.
        //──────────────────────────────────────────────────────

        if (
            old_mode === "hint" &&
            new_mode === "normal"
        ) {
            if (hintEscapePressed) {
                insertPreferredState =
                    transientReturnState ??
                    "temporary-normal";

                hintEscapePressed = false;
                transientReturnState = null;

                return;
            }

            hintEscapePressed = false;
            transientReturnState = null;

            insertPreferredState = "insert";

            await glide.excmds.execute(
                "mode_change insert",
            );

            return;
        }

        //──────────────────────────────────────────────────────
        // Normal → another transient mode
        //──────────────────────────────────────────────────────
        //
        // Examples:
        //
        //     /
        //     ?
        //     :
        //──────────────────────────────────────────────────────

        if (
            old_mode === "normal" &&
            new_mode !== "normal"
        ) {
            transientReturnState =
                insertPreferredState ===
                    "persistent-normal"
                    ? "persistent-normal"
                    : "temporary-normal";

            return;
        }

        //──────────────────────────────────────────────────────
        // Transient mode → Normal
        //──────────────────────────────────────────────────────

        if (
            old_mode !== "normal" &&
            old_mode !== "hint" &&
            new_mode === "normal"
        ) {
            if (
                transientReturnState !== null
            ) {
                insertPreferredState =
                    transientReturnState;

                transientReturnState = null;
            }

            return;
        }
    },
);


//──────────────────────────────────────────────────────────────
// Normal command handling
//──────────────────────────────────────────────────────────────

glide.autocmds.create(
    "KeyStateChanged",
    ({
        mode,
        sequence,
        partial,
    }) => {
        if (!insertPreferredSite) {
            return;
        }

        //──────────────────────────────────────────────────────
        // Hint Escape
        //──────────────────────────────────────────────────────

        if (
            mode === "hint" &&
            !partial &&
            sequence.length === 1 &&
            sequence[0] === "<Esc>"
        ) {
            hintEscapePressed = true;

            return;
        }

        if (mode !== "normal") {
            return;
        }

        //──────────────────────────────────────────────────────
        // Partial Normal command
        //──────────────────────────────────────────────────────
        //
        // Example:
        //
        //     d
        //
        // may still become:
        //
        //     dw
        //     db
        //     d$
        //
        // so remain in Normal until the command resolves.
        //──────────────────────────────────────────────────────

        if (partial) {
            return;
        }

        if (sequence.length === 0) {
            return;
        }

        // Escape is not used to enter Persistent Normal.
        //
        // If Glide happens to report it through KeyStateChanged,
        // simply leave Temporary Normal alone.
        if (
            sequence.length === 1 &&
            sequence[0] === "<Esc>"
        ) {
            return;
        }

        //──────────────────────────────────────────────────────
        // Transient Normal commands
        //──────────────────────────────────────────────────────
        //
        // These are handled by ModeChanged instead.
        //──────────────────────────────────────────────────────

        if (
            sequence.length === 1 &&
            transientNormalCommands.has(
                sequence[0],
            )
        ) {
            transientReturnState =
                insertPreferredState ===
                    "persistent-normal"
                    ? "persistent-normal"
                    : "temporary-normal";

            return;
        }

        //──────────────────────────────────────────────────────
        // Commands that make Normal persistent
        //──────────────────────────────────────────────────────

        if (
            sequence.length === 1 &&
            persistentNormalCommands.has(
                sequence[0],
            )
        ) {
            insertPreferredState =
                "persistent-normal";

            transientReturnState = null;

            return;
        }

        //──────────────────────────────────────────────────────
        // Persistent Normal
        //──────────────────────────────────────────────────────
        //
        // Once entered, ordinary Normal commands stay Normal.
        //
        // Actually entering Insert mode is what resets this.
        //──────────────────────────────────────────────────────

        if (
            insertPreferredState ===
            "persistent-normal"
        ) {
            return;
        }

        //──────────────────────────────────────────────────────
        // Ordinary completed Temporary-Normal command
        //──────────────────────────────────────────────────────
        //
        // Let Glide finish the command first.
        //
        // If the command left us in Normal, return to Insert.
        //──────────────────────────────────────────────────────

        Promise.resolve().then(
            async () => {
                if (
                    !insertPreferredSite ||
                    insertPreferredState !==
                        "temporary-normal" ||
                    transientReturnState !== null ||
                    glide.ctx.mode !== "normal"
                ) {
                    return;
                }

                insertPreferredState = "insert";

                await glide.excmds.execute(
                    "mode_change insert",
                );
            },
        );
    },
);


// 3. AI Chatbots - Safe Enter behavior
// Removes the fear of accidentally sending a prompt when you really meant to go down a line with return
//
// All configured sites:
//
//     Insert Enter
//         → Shift+Enter
//         → New line instead of accidentally sending.
//
//     Insert Ctrl+Enter
//         → Send prompt
//         → Enter Normal mode
//         → Focus the largest scrollable element.
//
//     Insert Ctrl+Alt+Enter
//         → Send prompt only.
//         → Stay in Insert mode.
//         → Do not change focus.
//
// Most sites:
//     Ctrl+Enter is sent directly to the website.
//
// Override sites:
//     Ctrl+Enter is converted to plain Enter.
//
//     Use this for sites where Ctrl+Enter does NOT natively send,
//     but regular Enter does.
//
// Source: Me & ChatGPT


//──────────────────────────────────────────────────────────────
// Sites with native Ctrl+Enter support
//──────────────────────────────────────────────────────────────

const safeEnterSites: string[] = [
    "chatgpt.com",
    "duck.ai",
    "grok.com",
    "claude.ai",
    "mistral.ai",
    "arena.ai",
	"lumo.proton.me"
];


//──────────────────────────────────────────────────────────────
// Sites without native Ctrl+Enter support
//──────────────────────────────────────────────────────────────
//
// These get:
//
//     Enter      → Shift+Enter
//     Ctrl+Enter → Enter
//
// Move a site from safeEnterSites into this list if its native
// Ctrl+Enter does not send the prompt.
//──────────────────────────────────────────────────────────────

const safeEnterCtrlOverrideSites: string[] = [
    // "example.ai",
];


//──────────────────────────────────────────────────────────────
// Helpers
//──────────────────────────────────────────────────────────────

const allSafeEnterSites = [
    ...safeEnterSites,
    ...safeEnterCtrlOverrideSites,
];


function safeEnterSiteMatches(
    hostname: string,
    sites: string[],
): boolean {
    hostname = hostname.toLowerCase();

    return sites.some((site) => {
        const host = site.toLowerCase();

        return (
            hostname === host ||
            hostname.endsWith(`.${host}`)
        );
    });
}


// Send using whichever key the current site expects.
//
// Native sites:
//     Ctrl+Enter
//
// Override sites:
//     Enter
async function safeEnterSend(
    hostname: string,
): Promise<void> {
    const key =
        safeEnterSiteMatches(
            hostname,
            safeEnterCtrlOverrideSites,
        )
            ? "<Enter>"
            : "<C-Enter>";

    await glide.keys.send(
        key,
        {
            skip_mappings: true,
        },
    );
}


//──────────────────────────────────────────────────────────────
// Safe Enter mappings
//──────────────────────────────────────────────────────────────

glide.autocmds.create(
    "UrlEnter",
    new RegExp(
        "^https?://([^/]*\\.)?(" +
        allSafeEnterSites
            .map(site =>
                site.replace(
                    /[.*+?^${}()|[\]\\]/g,
                    "\\$&",
                )
            )
            .join("|") +
        ")(/|:|$)"
    ),

    async ({ url }) => {
        const hostname =
            new URL(url).hostname.toLowerCase();


        //──────────────────────────────────────────────────────
        // Enter → Shift+Enter
        //──────────────────────────────────────────────────────

        glide.buf.keymaps.set("insert", "<Enter>", async () => {
            // While typing in the URL bar, Enter must navigate normally.
            // urlBarOwnsKey() reads Firefox's live focus state at this exact
            // moment - it never relies on remembered state (see the
            // "URL bar → Insert mode" section for why).
            if (urlBarOwnsKey("<Enter>")) {
                await glide.keys.send("<Enter>", { skip_mappings: true });
                return;
            }

            await glide.keys.send(
                "<S-Enter>",
                {
                    skip_mappings: true,
                },
            );
        }, {
            description: "Insert newline without sending prompt",
        });


        //──────────────────────────────────────────────────────
        // Ctrl+Enter → Send, then Normal + focus chat
        //──────────────────────────────────────────────────────

        glide.buf.keymaps.set("insert", "<C-Enter>", async ({ tab_id }) => {
            if (urlBarOwnsKey("<C-Enter>")) {
                await glide.keys.send("<C-Enter>", { skip_mappings: true });
                return;
            }

            await safeEnterSend(
                hostname,
            );

            await glide.excmds.execute(
                "mode_change normal",
            );

            await focusLargestScrollable(
                tab_id,
            );
        }, {
            description: "Send prompt, enter Normal mode, and focus chat",
        });


        //──────────────────────────────────────────────────────
        // Ctrl+Alt+Enter → Send only
        //──────────────────────────────────────────────────────
        //
        // Same send behavior as Ctrl+Enter, but:
        //
        //     Do NOT enter Normal mode.
        //     Do NOT change focus.
        //
        // Useful when sending something but immediately wanting
        // to continue typing in the same editor.
        //──────────────────────────────────────────────────────

        glide.buf.keymaps.set("insert", "<C-A-Enter>", async () => {
            if (urlBarOwnsKey("<C-A-Enter>")) {
                await glide.keys.send("<C-A-Enter>", { skip_mappings: true });
                return;
            }

            await safeEnterSend(
                hostname,
            );
        }, {
            description: "Send prompt and stay in Insert mode",
        });
    },
);


//3. Custom Keybinds

//A. Outlook (outlook.cloud.microsoft, outlook.office.com)
//
// Registered in the normal-mode keymap table via a synchronous, idempotent
// UrlEnter sync (no async cleanup callback, so zero late-cleanup race).
// Why global sync instead of glide.buf.keymaps here: Glide's Which-Key popup
// and :map only read glide.keymaps.list() (global mappings), so syncing them
// in/out on UrlEnter makes pressing "!" on Outlook show every tag description
// in Which-Key while keeping non-Outlook sites completely clean.

const OUTLOOK_URL_RE = /^https:\/\/outlook\.(office\.com|cloud\.microsoft)\//i;

// The session-expired banner. Fluent rebuilds the hashed classes, so match
// the title and the button text. One click per button element; a new bar
// is a new button and gets clicked too.
async function watchOutlookSignIn(tabId: number): Promise<void> {
    try {
        await glide.content.execute(() => {
            const mark = "__glideOutlookSignIn";
            const page = window as unknown as Record<string, boolean>;
            if (page[mark]) return;
            page[mark] = true;

            const clicked = new WeakSet<HTMLButtonElement>();

            const signInButton = (): HTMLButtonElement | null => {
                for (const bar of document.querySelectorAll(".fui-MessageBar")) {
                    const title = bar.querySelector(".fui-MessageBarTitle");
                    if (title?.textContent?.trim() !== "You need to sign in.") continue;
                    const button = bar.querySelector(".fui-MessageBarActions button");
                    if (
                        button instanceof HTMLButtonElement
                        && button.textContent?.trim() === "Sign in"
                    ) {
                        return button;
                    }
                }
                return null;
            };

            const clickSignIn = () => {
                const button = signInButton();
                if (!button || clicked.has(button)) return;
                clicked.add(button);
                button.click();
            };

            let scheduled = false;
            new MutationObserver(() => {
                if (scheduled) return;
                scheduled = true;
                requestAnimationFrame(() => {
                    scheduled = false;
                    clickSignIn();
                });
            }).observe(document.documentElement, {
                childList: true,
                subtree: true,
            });
            clickSignIn();
        }, {
            tab_id: tabId,
        });
    } catch {
        // The tab closed, or the page does not allow content scripts.
    }
}

// Set order tags are applied relative to their structure in the array.
const outlookReverseOrder = false;

async function applyOutlookCategories(tags: string[]): Promise<void> {
    await glide.excmds.execute("mode_change insert");

    // Open the Categories dialog.
    await glide.keys.send("q");
    await glide.keys.send("c");

    await new Promise(resolve => setTimeout(resolve, 100));

    // Choose the order in which the tags will be added.
    const tagsToAdd = outlookReverseOrder
        ? [...tags].reverse()
        : tags;

    // Add every tag.
    for (let i = 0; i < tagsToAdd.length; i++) {
        const tag = tagsToAdd[i];

        await glide.keys.send(tag);
        await glide.keys.send("<Enter>");

        // If there are more tags to enter, clear the search box.
        if (i < tagsToAdd.length - 1) {
            await glide.keys.send("<C-a>");
            await glide.keys.send("<Backspace>");
        }
    }

    await glide.keys.send("<Esc><Esc>");
}

const OUTLOOK_NORMAL_KEYS = [
    "<S-j>",
    "!s",
    "!k",
    "!f",
    "!n",
    "!r",
    "<S-@>",
] as const;

// Keys Outlook should receive unchanged. Everywhere else, Glide keeps them.
// skip_mappings sends the key to the page without running this mapping again.
// restore() puts the old mapping back when you leave Outlook.
// Insert-mode <C-i> is still jumplist_forward. The <leader>i remap only
// removed the normal-mode mapping.
const OUTLOOK_PASSTHROUGH = [
    {
        mode: "insert" as const,
        key: "<C-i>",
        description: "Pass Ctrl+I through to Outlook",
        restore: () => {
            glide.keymaps.set("insert", "<C-i>", "jumplist_forward");
        },
    },
    {
        mode: "insert" as const,
        key: "<C-b>",
        description: "Pass Ctrl+B through to Outlook",
        restore: () => {
            safeDel("insert", "<C-b>");
        },
    },
];

let outlookKeymapsActive = false;

glide.autocmds.create("UrlEnter", /./, ({ url, tab_id }) => {
    let activeUrl = url;
    try {
        activeUrl = glide.ctx.url.href;
    } catch {
        // Fall back to the UrlEnter event URL.
    }

    const onOutlook = OUTLOOK_URL_RE.test(activeUrl);

    if (!onOutlook) {
        if (outlookKeymapsActive) {
            outlookKeymapsActive = false;
            for (const lhs of OUTLOOK_NORMAL_KEYS) {
                safeDel("normal", lhs);
            }
            for (const binding of OUTLOOK_PASSTHROUGH) {
                binding.restore();
            }
        }
        return;
    }

    void watchOutlookSignIn(tab_id);

    if (outlookKeymapsActive) {
        return;
    }

    outlookKeymapsActive = true;

    // a. Select the autocorrected word from the Alt+Down menu with Shift+J
    // Source: Me
    glide.keymaps.set("normal", "<S-j>", async () => {
        await glide.keys.send("<A-Down>");
    }, {
        description: "Select autocorrected word from Outlook menu",
    });

    //──────────────────────────────────────────────────────────
    // Outlook Auto Add Categories (!s, !k, !f, !n, !r)
    // Direct multi-key mappings (no glide.keys.next() listener)
    //──────────────────────────────────────────────────────────

    glide.keymaps.set("normal", "!s", () => applyOutlookCategories([
        "Not Phishing",
        "spam",
    ]), {
        description: "Outlook categories: Not Phishing, spam",
    });

    glide.keymaps.set("normal", "!k", () => applyOutlookCategories([
        "Not Phishing",
        "KnowBe4",
    ]), {
        description: "Outlook categories: Not Phishing, KnowBe4",
    });

    glide.keymaps.set("normal", "!f", () => applyOutlookCategories([
        "Not Phishing",
        "Fairmount",
    ]), {
        description: "Outlook categories: Not Phishing, Fairmount",
    });

    glide.keymaps.set("normal", "!n", () => applyOutlookCategories([
        "Not Phishing",
    ]), {
        description: "Outlook category: Not Phishing",
    });

    glide.keymaps.set("normal", "!r", () => applyOutlookCategories([
        "Not Phishing",
        "Returned",
    ]), {
        description: "Outlook categories: Not Phishing, Returned",
    });

    // Let Shift + 2 (@) clear two categories from an email
    glide.keymaps.set("normal", "<S-@>", async () => {
        await glide.excmds.execute("mode_change insert");
        await glide.keys.send("c");
        await new Promise(resolve => setTimeout(resolve, 50));
        await glide.keys.send("<Esc>");
        await glide.keys.send("<Up>");
        await glide.keys.send("<Enter>");
    }, {
        description: "Clear two Outlook categories from email",
    });

    // b. Pass these keys straight through. Add more in OUTLOOK_PASSTHROUGH.
    for (const binding of OUTLOOK_PASSTHROUGH) {
        glide.keymaps.set(binding.mode, binding.key, async () => {
            await glide.keys.send(binding.key, { skip_mappings: true });
        }, {
            description: binding.description,
        });
    }

    // ( and ) are global. Re-bind them here so an Outlook UrlEnter cannot
    // leave the old region keys, or a safeDel of those keys, in place.
    glide.keymaps.set("normal", ")", ({ tab_id }) =>
        focusScrollableSide(tab_id, 1),
    {
        description: "Focus the next scrollable element to the right",
    });
    glide.keymaps.set("normal", "(", ({ tab_id }) =>
        focusScrollableSide(tab_id, -1),
    {
        description: "Focus the next scrollable element to the left",
    });
});

// Already on Outlook when the config loads: UrlEnter will not fire again.
void (async () => {
    try {
        if (!OUTLOOK_URL_RE.test(glide.ctx.url.href)) return;
        const tab = await glide.tabs.active();
        if (tab.id != null) await watchOutlookSignIn(tab.id);
    } catch {
        // No tab yet.
    }
})();


//B. Super Productivity
//
// After Enter is pressed in Insert mode, pass the next Escape
// directly to Super Productivity so it can close its task-entry
// UI without taking Glide out of Insert.
//
// Any other Escape behaves normally and enters Temporary Normal.

glide.autocmds.create(
    "UrlEnter",
    {
        hostname: "app.super-productivity.com",
    },
    async () => {
        let enterPressed = false;


        glide.buf.keymaps.set(
            "insert",
            "<Enter>",
            async () => {
                if (!urlBarFocusedNow()) {
                    enterPressed = true;
                }

                await glide.keys.send(
                    "<Enter>",
                    {
                        skip_mappings: true,
                    },
                );
            },
            {
                description: "Confirm Super Productivity entry and arm Escape close",
            },
        );


        glide.buf.keymaps.set(
            "insert",
            "<Esc>",
            async () => {
                if (enterPressed) {
                    enterPressed = false;

                    await glide.keys.send(
                        "<Esc>",
                        {
                            skip_mappings: true,
                        },
                    );

                    return;
                }


                enterPressed = false;

                // Tell Insert-Preferred that this is an
                // intentional Escape, not a focus-driven
                // Insert → Normal transition.
                await insertPreferredEscape();
            },
            {
                description: "Close Super Productivity task entry or exit Insert mode",
            },
        );
    },
);


//C. TELS
// Shift+1 (!) then a key. m is me, j is my boss, i is IT Request, a is Assets.
// Real names are glide.g.my_name and glide.g.my_boss_name in local.ts,
// which is not in the repo. See example.local.ts.
declare global {
    interface GlideGlobals {
        my_name?: string;
        my_boss_name?: string;
    }
}

function telsPerson(slot: "my_name" | "my_boss_name"): string {
    const name = glide.g[slot]?.trim();
    if (!name) throw new Error(`Set glide.g.${slot} in local.ts.`);
    return encodeURIComponent(name);
}

function telsWorkOrders(query: string): string {
    return "https://www.tels.net/TELS/Work/WorkOrders/?pk=0&q="
        + query
        + "&s=1&s=2&sbd=Priority.ASC&sbd=DueDate.ASC";
}

glide.autocmds.create("UrlEnter", {
    hostname: "www.tels.net",
}, async () => {
    const mySitePages: Record<string, () => string> = {
        m: () => telsWorkOrders(telsPerson("my_name")),
        j: () => telsWorkOrders(telsPerson("my_boss_name")),
        i: () => "https://www.tels.net/TELS/Work/WorkOrders/?c=IT Request&ci=18&pk=0&s=1&s=2&sbd=Priority.ASC&sbd=DueDate.ASC",
        a: () => "https://www.tels.net/TELS/Assets/",
    };

    safeDel("normal", "<S-!>");
    glide.keymaps.set("normal", "<S-!>", async ({ tab_id }) => {
        const key = (await glide.keys.next()).glide_key.toLowerCase();
        const url = mySitePages[key];
        if (!url) return;
        await browser.tabs.update(tab_id, { url: url() });
    }, {
        description: "TELS: m me, j boss, i IT Request, a Assets",
    });

    return () => {
        safeDel("normal", "<S-!>");
    };
});



//Applications


//1.
//──────────────────────────────────────────────────────────────
// Glide Snippet Engine 1.0
// Manual Keyword snippet expansion (default trigger: <F4>)
//──────────────────────────────────────────────────────────────
// Note: Caps Lock is remapped to F4 on my Windows work keyboard,
// so that I can use Alt + Caps Lock to close windows, so you may
// want to remap this to something easier to hit for you.
//
// Usage:
// <Trigger Key> + ew + <Space> -> 🥹
// <Trigger Key> + check + <Space> -> ✅
// With the preview enabled, Enter selects the shown emoji; Space and .
// still confirm exact snippets without an extra step.
//
// Snippets are stored with a leading "q", but the "q" does not
// need to be typed when manually expanding a snippet.
//
// The snippet engine only runs while a snippet mapping is active.
// It does not maintain a background key listener.
// The preview's command-mode keys pass through outside its picker.

const snippetTriggerKey = "<F4>";
const showCommandLinePreviewWithsnippetTriggerKey = false;

const snippetAltTriggerKey = "<S-F4>";
const snippetCopyTriggerKey = "<C-S-F4>";


const SnippetEngine = {

    snippets: {

        // Emoji
        q100: "💯",
        qa: "🫨",
        qa2: "🫨🫨",
        qa3: "🫨🫨🫨",
        qaca: "🫨🥳🫨",
        qand: "🦆",
        qanm: "🐒",
        qanp: "🐼",
        qarm: "💪",
        qbaby: "👶",
        qbike: "🚴‍♂️",
        qbox: "◽",
        qc: "😁",
        qc2: "😁😁",
        qc3: "😁😁😁",
        qca: "😆",
        qcb: "🤯",
        qcb2: "🤯🤯",
        qcb3: "🤯🤯🤯",
        qcc: "🥳",
        qcc2: "🥳🥳",
        qcc3: "🥳🥳🥳",
        qccac: "🥳🫨🥳",
        qce: "😃",
        qcf: "👊😎",
        qch: "😄",
        qcheck: "✅",
        qco: "😎",
        qcoa: "💪😎",
        qcof: "👊😎",
        qcok: "😎👌",
        qcot: "😎👍",
        qcow: "🐮",
        qcross: "✝️",
        qcs: "😅",
        qcst: "🗿",
        qct: "😎👍",
        qcw: "😱",
        qd: "😭",
        qdb: "🤧",
        qdc: "😔",
        qdis: "🥸",
        qdm: "🫠",
        qdowna: "⬇️",
        qdt: "🥲",
        qdtt: "😢",
        qe: "👀",
        qeb: "🤨",
        qeh: "🫣",
        qer: "🙄",
        qes: "🤩",
        qew: "🥹",
        qex: "😵",
        qf: "🔥",
        qg: "🐐",
        qh: "❤️",
        qh2: "❤️❤️",
        qh3: "❤️❤️❤️",
        qhaa: "🫡",
        qhac: "👏",
        qhach: "🤌",
        qhad: "👇",
        qhaf: "👊",
        qhah: "🫶",
        qhahf: "🫰",
        qhal: "🤟",
        qhap: "🤦",
        qhar: "🤘",
        qhas: "🤝",
        qhat: "🤔",
        qhau: "☝️",
        qhaw: "👋",
        qhb: "❤️‍🩹",
        qhe: "😍",
        qhf: "❤️‍🔥",
        qhk: "😘",
        qhl: "🥰",
        qhug: "🤗",
        qhuh: "🧐",
        ql: "😂",
        qll: "🤣",
        qls: "😅",
        qmist: "😶‍🌫️",
        qn: "🙂‍↕️",
        qnerd: "🤓",
        qo: "😯",
        qof: "😮‍💨",
        qok: "👌",
        qoo: "😦",
        qp: "🙏",
        qp2: "🙏🙏",
        qp3: "🙏🙏🙏",
        qparty: "🎉",
        qpeep: "🐥",
        qraise: "🙋",
        qrobot: "🤖",
        qs: "🙂",
        qsb: "☺️",
        qsbb: "😊",
        qsh: "😇",
        qshrug: "🤷",
        qsk: "💀",
        qsl: "😴",
        qsmirk: "😏",
        qsnail: "🐌",
        qsp: "😌",
        qsparkle: "✨",
        qt: "👍",
        qt2: "👍👍",
        qtee: "😬",
        qthrow: "🤮",
        qtr: "🚂",
        qturk: "🦃",
        qup: "⬆️",
        qwink: "😉",
        qwiz: "🧙🏿‍♂️",
        qwoozy: "😵‍💫",
        qx: "❌",
        qyawn: "🥱",

        //Unicode Characters
        qshrugg: "¯\\_(ツ)_/¯",
    },

    // Keys that confirm a snippet.
    triggerKeys: [
        "<Space>",
        ".",
    ],

};


//──────────────────────────────────────────────────────────────
// Insert text at the cursor without deleting anything.
//──────────────────────────────────────────────────────────────

async function insertText(
    tab_id: number,
    text: string,
): Promise<void> {

    await glide.content.execute(

        (text) => {

            document.execCommand(
                "insertText",
                false,
                text,
            );

        },

        {
            tab_id,
            args: [text],
        },

    );

}

type SnippetFocus = {
    target: number[] | null;
    start: number | null;
    end: number | null;
    range: {
        start: number[];
        startOffset: number;
        end: number[];
        endOffset: number;
    } | null;
};

// The command line takes focus, so remember the editable element and caret
// before opening it. DOM paths cross the content-execute boundary safely.
async function rememberSnippetFocus(tab_id: number): Promise<SnippetFocus> {
    return await glide.content.execute(() => {
        const path = (node: Node | null): number[] | null => {
            if (!node) return null;
            const indices: number[] = [];
            while (node !== document) {
                const parent: Node | null = node.parentNode;
                if (!parent) return null;
                indices.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
                node = parent;
            }
            return indices;
        };

        const target = document.activeElement;
        const field = target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ? target : null;
        const selection = window.getSelection();
        const range = target instanceof HTMLElement && target.isContentEditable &&
                selection?.rangeCount ? selection.getRangeAt(0) : null;
        const rangeStart = range && path(range.startContainer);
        const rangeEnd = range && path(range.endContainer);

        return {
            target: path(target),
            start: field?.selectionStart ?? null,
            end: field?.selectionEnd ?? null,
            range: rangeStart && rangeEnd ? {
                start: rangeStart,
                startOffset: range!.startOffset,
                end: rangeEnd,
                endOffset: range!.endOffset,
            } : null,
        };
    }, { tab_id });
}

async function finishSnippetPreview(
    tab_id: number,
    focus: SnippetFocus,
    emoji?: string,
): Promise<void> {
    if ((await glide.tabs.active()).id !== tab_id) return;

    await glide.content.execute((saved, text) => {
        const nodeAt = (indices: number[] | null): Node | null => {
            if (!indices) return null;
            let node: Node | null = document;
            for (const index of indices) {
                node = node?.childNodes[index] ?? null;
            }
            return node;
        };

        const target = nodeAt(saved.target);
        if (target instanceof HTMLElement && target.isConnected) {
            target.focus({ preventScroll: true });
            if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
                saved.start !== null && saved.end !== null) {
                target.setSelectionRange(saved.start, saved.end);
            } else if (saved.range) {
                const start = nodeAt(saved.range.start);
                const end = nodeAt(saved.range.end);
                if (start && end) {
                    try {
                        const range = document.createRange();
                        range.setStart(start, saved.range.startOffset);
                        range.setEnd(end, saved.range.endOffset);
                        const selection = window.getSelection();
                        selection?.removeAllRanges();
                        selection?.addRange(range);
                    } catch {
                        // The page may have replaced its text while the picker was open.
                    }
                }
            }
        }

        if (text) document.execCommand("insertText", false, text);
    }, { tab_id, args: [focus, emoji ?? null] });

    await glide.excmds.execute("mode_change insert");
}

type SnippetPreviewSession = {
    tab_id: number;
    focus: SnippetFocus;
    query: string;
    completed: boolean;
    copy: boolean;
};

let snippetPreviewSession: SnippetPreviewSession | null = null;

async function acceptSnippetPreview(
    session: SnippetPreviewSession,
    emoji: string,
): Promise<void> {
    if (session.completed) return;
    session.completed = true;
    if (snippetPreviewSession === session) snippetPreviewSession = null;
    await glide.commandline.close();
    try {
        if (session.copy) await navigator.clipboard.writeText(emoji);
    } finally {
        await finishSnippetPreview(
            session.tab_id,
            session.focus,
            session.copy ? undefined : emoji,
        );
    }
}

async function showSnippetPreview(tab_id: number, copy = false): Promise<void> {
    const focus = await rememberSnippetFocus(tab_id);
    const session: SnippetPreviewSession = {
        tab_id, focus, query: "", completed: false, copy,
    };
    snippetPreviewSession = session;

    const onExit = () => {
        glide.autocmds.remove("CommandLineExit", onExit);
        // Enter closes the command line before running the selected option.
        setTimeout(() => {
            if (session.completed || snippetPreviewSession !== session) return;
            snippetPreviewSession = null;
            void finishSnippetPreview(tab_id, focus).catch(error => {
                console.error("[snippet preview] Could not restore focus:", error);
            });
        }, 0);
    };
    glide.autocmds.create("CommandLineExit", onExit);

    try {
        await glide.commandline.show({
            title: copy ? "Copy emoji to clipboard" : "Emoji snippets",
            options: Object.entries(SnippetEngine.snippets).map(([key, emoji]) => {
                const code = key.slice(1);
                return {
                    label: code,
                    description: emoji,
                    matches({ input }) {
                        const query = input.trim().toLowerCase();
                        session.query = query;
                        return code.startsWith(query);
                    },
                    execute({ input }) {
                        const query = input.trim().toLowerCase();
                        if (!code.startsWith(query)) return;
                        void acceptSnippetPreview(session, emoji).catch(error => {
                            console.error("[snippet preview] Could not insert emoji:", error);
                        });
                    },
                };
            }),
        });
    } catch (error) {
        glide.autocmds.remove("CommandLineExit", onExit);
        if (snippetPreviewSession === session) snippetPreviewSession = null;
        throw error;
    }
}

// Shift+F4 always uses the preview, even when the default mapping does not.
for (const trigger of SnippetEngine.triggerKeys) {
    glide.keymaps.set("command", trigger, async () => {
        const session = snippetPreviewSession;
        if (!session || !glide.commandline.is_active()) {
            await glide.keys.send(trigger, { skip_mappings: true });
            return;
        }

        const emoji = SnippetEngine.snippets[`q${session.query}`];
        if (emoji) {
            await acceptSnippetPreview(session, emoji);
        } else {
            await glide.commandline.close();
        }
    });
}


//──────────────────────────────────────────────────────────────
// Manual snippet expansion
//──────────────────────────────────────────────────────────────

glide.keymaps.set("insert", snippetTriggerKey, async ({ tab_id }) => {

    if (showCommandLinePreviewWithsnippetTriggerKey) {
        await showSnippetPreview(tab_id);
        return;
    }

    let typed = "";

    while (true) {

        const key = (await glide.keys.next()).glide_key;

        // A configured trigger key confirms the snippet.
        if (SnippetEngine.triggerKeys.includes(key)) {

            const snippet =
                SnippetEngine.snippets[`q${typed}`];

            // Unknown snippet -> cancel.
            if (!snippet) {
                return;
            }

            await insertText(
                tab_id,
                snippet,
            );

            // Return to insert mode.
            await glide.excmds.execute(
                "mode_change insert",
            );

            return;
        }

        // ESC cancels.
        if (key === "<Esc>") {
            return;
        }

        // Otherwise keep building the snippet.
        typed += key;

    }

}, {
    description: "Expand keyword snippet",
});

glide.keymaps.set("insert", snippetAltTriggerKey, async ({ tab_id }) => {
    await showSnippetPreview(tab_id);
}, {
    description: "Expand emoji snippet with command line preview",
});

glide.keymaps.set("normal", snippetCopyTriggerKey, async ({ tab_id }) => {
    await showSnippetPreview(tab_id, true);
}, {
    description: "Copy emoji snippet from command line preview",
});


//2. Local text snippet history
// Explicit saves only. This file stays in the local Glide profile, outside
// the Git-backed config directory; it is never sent to a service.
// Change m or , here to change the entire corresponding key family.
const textSnippetPrefix = "m";
const textSnippetPasteSymbol = ",";
const textSnippetEntryCap = 100;

const textSnippetSaveKey = `<C-${textSnippetPrefix}>`;
const textSnippetPasteNewestKey = `<C-${textSnippetPasteSymbol}>`;
const textSnippetPasteSecondKey = `<C-A-${textSnippetPasteSymbol}>`;
// On a US layout, Shift+, produces <. Glide names that key <lt>.
const textSnippetPasteThirdKey = textSnippetPasteSymbol === ","
    ? "<C-A-lt>"
    : `<C-S-A-${textSnippetPasteSymbol}>`;
const textSnippetDeleteNewestKey = `${textSnippetPrefix}dm`;
const textSnippetDeleteAllKey = `${textSnippetPrefix}dac`;
const textSnippetPasteKey = `${textSnippetPrefix}op`;
const textSnippetCopyKey = `${textSnippetPrefix}oc`;
const textSnippetDeleteKey = `${textSnippetPrefix}od`;
const textSnippetNewTabKey = `${textSnippetPrefix}oo`;
const textSnippetMoveKey = `${textSnippetPrefix}om`;
const textSnippetYankLineKey = `${textSnippetPrefix}yy`;
const textSnippetDeleteLineKey = `${textSnippetPrefix}dd`;

// Use Glide's native path join so Windows profile paths stay absolute.
const textSnippetFile = glide.path.join(
    glide.path.profile_dir,
    "glide-text-snippets.json",
);
let textSnippetCache: Promise<string[]> | null = null;
let textSnippetWrites: Promise<void> = Promise.resolve();

async function textSnippetRead(): Promise<string[]> {
    if (!textSnippetCache) {
        const pending = (async () => {
            if (!(await glide.fs.exists(textSnippetFile))) return [];
            const raw = await glide.fs.read(textSnippetFile, "utf8");
            let data: unknown;
            try {
                data = JSON.parse(raw);
            } catch {
                throw new Error("Saved text snippet file is malformed; nothing was overwritten.");
            }
            if (!data || typeof data !== "object" ||
                (data as { version?: unknown }).version !== 1 ||
                !Array.isArray((data as { entries?: unknown }).entries) ||
                !(data as { entries: unknown[] }).entries.every(item => typeof item === "string")) {
                throw new Error("Saved text snippet file has an unknown format; nothing was overwritten.");
            }
            return (data as { entries: string[] }).entries.slice(0, textSnippetEntryCap);
        })();
        textSnippetCache = pending;
        void pending.catch(() => {
            if (textSnippetCache === pending) textSnippetCache = null;
        });
    }
    return await textSnippetCache;
}

// Serialize reads and writes so rapid saves and deletes cannot lose entries.
async function textSnippetList(): Promise<string[]> {
    await textSnippetWrites;
    return [...await textSnippetRead()];
}

function textSnippetChange(update: (items: string[]) => string[] | null): Promise<void> {
    const task = textSnippetWrites.then(async () => {
        const previous = await textSnippetRead();
        const next = update([...previous]);
        if (!next) return;
        await glide.fs.write(textSnippetFile, JSON.stringify({ version: 1, entries: next }));
        textSnippetCache = Promise.resolve(next);
    });
    textSnippetWrites = task.catch(() => {});
    return task;
}

async function textSnippetStore(text: string): Promise<void> {
    await textSnippetChange(items => {
        if (items[0] === text) return null;
        return [text, ...items].slice(0, textSnippetEntryCap);
    });
}

async function textSnippetSelection(tab_id: number): Promise<string> {
    return await glide.content.execute(() => {
        if (!document.hasFocus()) return "";
        const active = document.activeElement;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
            const start = active.selectionStart;
            const end = active.selectionEnd;
            return start !== null && end !== null && end > start
                ? active.value.slice(start, end) : "";
        }
        return window.getSelection()?.toString() ?? "";
    }, { tab_id });
}

async function textSnippetPaste(tab_id: number, text: string): Promise<void> {
    if ((await glide.tabs.active()).id !== tab_id) return;
    const inserted = await glide.content.execute((value) => {
        const active = document.activeElement;
        if (!(active instanceof HTMLInputElement ||
            active instanceof HTMLTextAreaElement ||
            (active instanceof HTMLElement && active.isContentEditable))) return false;
        return document.execCommand("insertText", false, value);
    }, { tab_id, args: [text] });
    if (!inserted) throw new Error("Focus an editable field before pasting a saved snippet.");
    await glide.excmds.execute("mode_change insert");
}

type TextSnippetPickerAction = "paste" | "copy" | "open";
type TextSnippetReturnMode = "normal" | "insert";

// Keep text matches and numbered matches together. Typing "2" includes both
// snippets containing that text and the entry whose displayed position is 2.
// Exact number matches are preferred when both exist (they appear in list order
// among all matches).
function textSnippetMatches(text: string, index: number, input: string): boolean {
    const query = input.trim().toLowerCase();
    if (!query) return true;
    if (/^\d+$/.test(query) && String(index + 1) === query) return true;
    return text.toLowerCase().includes(query);
}

// Reuse the URL-bar workflow from `n`, letting Firefox resolve URLs, searches,
// and keyword bookmarks with the user's existing browser configuration.
async function textSnippetOpenInNewTab(text: string): Promise<void> {
    const query = text.replace(/\s+/g, " ").trim();
    if (!query) return;

    await glide.excmds.execute("tab_new about:blank");
    await new Promise(resolve => setTimeout(resolve, 100));
    await glide.excmds.execute("mode_change insert");
    await glide.keys.send("<C-l>");
    await glide.keys.send(query);
    await glide.keys.send("<Enter>");
}

async function textSnippetPicker(
    tab_id: number,
    action: TextSnippetPickerAction,
    returnMode: TextSnippetReturnMode,
): Promise<void> {
    const items = await textSnippetList();
    if (!items.length) throw new Error("No saved text snippets.");

    // Content access is optional. If an editable page field can be captured,
    // restore it normally. Otherwise mop can still paste through the URL bar.
    // This also lets the menus open on restricted pages (about:newtab, etc.).
    let focus: SnippetFocus | null = null;
    if (action === "copy") {
        try {
            focus = await rememberSnippetFocus(tab_id);
        } catch {
            // Browser-internal pages such as about:newtab reject content access.
        }
    } else if (action === "paste") {
        try {
            const editable = await glide.content.execute(() => {
                const active = document.activeElement;
                return active instanceof HTMLInputElement ||
                    active instanceof HTMLTextAreaElement ||
                    (active instanceof HTMLElement && active.isContentEditable);
            }, { tab_id });
            if (editable) focus = await rememberSnippetFocus(tab_id);
        } catch {
            // Browser-internal pages such as about:newtab reject content access.
        }
    }

    let selected = false;
    const restore = async (text?: string) => {
        if ((await glide.tabs.active()).id !== tab_id) return;
        if (focus) {
            await finishSnippetPreview(tab_id, focus, text).catch(() => {});
            if (text === undefined) {
                await glide.excmds.execute(`mode_change ${returnMode}`);
            }
        } else if (text !== undefined && action === "paste") {
            // The URL bar is browser chrome, not page DOM. Use the system
            // clipboard and Ctrl+L/Ctrl+V when no editable page target exists.
            await navigator.clipboard.writeText(text);
            await glide.excmds.execute("mode_change insert");
            await glide.keys.send("<C-l>");
            await glide.keys.send("<C-v>", { skip_mappings: true });
        } else if (text === undefined) {
            await glide.excmds.execute(`mode_change ${returnMode}`);
        }
    };
    const onExit = () => {
        glide.autocmds.remove("CommandLineExit", onExit);
        setTimeout(() => {
            if (!selected) void restore().catch(error => console.error("[text snippets]", error));
        }, 0);
    };
    glide.autocmds.create("CommandLineExit", onExit);
    try {
        await glide.commandline.show({
            title: action === "copy"
                ? "Copy saved text"
                : action === "open"
                    ? "Open saved text in new tab"
                    : "Paste saved text",
            options: items.map((text, index) => {
                const preview = text.replace(/\s+/g, " ").slice(0, 90);
                return {
                    label: `${index + 1}. ${preview}${text.length > 90 ? "…" : ""}`,
                    description: `${text.length} characters`,
                    matches({ input }: { input: string }) {
                        return textSnippetMatches(text, index, input);
                    },
                    execute() {
                        selected = true;
                        void (async () => {
                            if ((await glide.tabs.active()).id !== tab_id && action !== "open") return;
                            if (action === "copy") {
                                try {
                                    await navigator.clipboard.writeText(text);
                                } finally {
                                    await restore();
                                }
                            } else if (action === "paste") {
                                await restore(text);
                            } else {
                                await textSnippetOpenInNewTab(text);
                            }
                        })().catch(error => console.error("[text snippets]", error));
                    },
                };
            }),
        });
    } catch (error) {
        glide.autocmds.remove("CommandLineExit", onExit);
        throw error;
    }
}

// Delete one entry, then reopen on the neighbor. The snippet below slides
// into the deleted slot. If that row was the last one, land on the one above.
async function textSnippetDeletePicker(tab_id: number, row = 0): Promise<void> {
    const items = await textSnippetList();
    if (!items.length) {
        await glide.commandline.show({
            title: "Delete saved text",
            options: [{
                label: "No saved text snippets",
                description: "Press Escape to close",
                matches: () => true,
                execute() {},
            }],
        });
        return;
    }

    const chosen = { current: false };
    const onExit = textSnippetMenuExit(chosen);
    glide.autocmds.create("CommandLineExit", onExit);

    try {
        await glide.commandline.show({
            title: "Delete saved text",
            options: items.map((text, index) => {
                const preview = text.replace(/\s+/g, " ").slice(0, 90);
                return {
                    label: `${index + 1}. ${preview}${text.length > 90 ? "…" : ""}`,
                    description: `${text.length} characters`,
                    matches({ input }: { input: string }) {
                        return textSnippetMatches(text, index, input);
                    },
                    execute() {
                        chosen.current = true;
                        void (async () => {
                            await textSnippetChange(entries => {
                                if (index >= entries.length) return null;
                                const next = [...entries];
                                next.splice(index, 1);
                                return next;
                            });
                            const remaining = (await textSnippetList()).length;
                            const landed = remaining === 0 ? 0 : Math.min(index, remaining - 1);
                            setTimeout(() => {
                                void textSnippetDeletePicker(tab_id, landed).catch(err =>
                                    console.error("[text snippets]", err));
                            }, 0);
                        })().catch(err => console.error("[text snippets]", err));
                    },
                };
            }),
        });
        await textSnippetFocusRow(Math.min(Math.max(row, 0), items.length - 1));
    } catch (error) {
        glide.autocmds.remove("CommandLineExit", onExit);
        throw error;
    }
}

// Land on the clicked row. `to` is that row's index before the move.
// Removing an earlier row first makes splicing back at `to` the old slot:
// the clicked row and the rows above it shift up. A move onto the top row
// shifts that row and everything below it down.
function textSnippetPlace(items: string[], from: number, to: number): string[] | null {
    if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return null;
    const next = items.slice();
    const [item] = next.splice(from, 1);
    if (item === undefined) return null;
    next.splice(to, 0, item);
    return next;
}

function textSnippetOption(text: string, index: number, execute: () => void) {
    const preview = text.replace(/\s+/g, " ").slice(0, 90);
    return {
        label: `${index + 1}. ${preview}${text.length > 90 ? "…" : ""}`,
        description: `${text.length} characters`,
        matches({ input }: { input: string }) {
            return textSnippetMatches(text, index, input);
        },
        execute,
    };
}

// The command line always opens on the first row. Step down to the row
// the user was already on. A failed step stays in the console.
async function textSnippetFocusRow(row: number): Promise<void> {
    const steps = row > 0 ? row : 0;
    for (let step = 0; step < steps; step++) {
        if (!glide.commandline.is_active()) return;
        try {
            await glide.excmds.execute("commandline_focus_next");
        } catch (error) {
            console.error("[text snippets]", error);
            return;
        }
    }
}

// close() runs CommandLineExit before the option's execute(), so a flag set
// inside execute is still false during onExit. Wait a microtask, by which
// time execute has set the flag, and only then leave the menu.
function textSnippetMenuExit(chosen: { current: boolean }): () => void {
    const onExit = () => {
        glide.autocmds.remove("CommandLineExit", onExit);
        queueMicrotask(() => {
            if (!chosen.current) {
                void glide.excmds.execute("mode_change normal").catch(() => {});
            }
        });
    };
    return onExit;
}

async function textSnippetMoveDestination(from: number, moving: string): Promise<void> {
    const items = await textSnippetList();
    if (items[from] !== moving) return;

    const chosen = { current: false };
    const onExit = textSnippetMenuExit(chosen);
    glide.autocmds.create("CommandLineExit", onExit);

    try {
        await glide.commandline.show({
            title: "Move it to this position",
            options: items.map((text, index) => textSnippetOption(text, index, () => {
                chosen.current = true;
                void (async () => {
                    let landed = from;
                    await textSnippetChange(entries => {
                        if (entries[from] !== moving) return null;
                        const next = textSnippetPlace(entries, from, index);
                        if (next) landed = index;
                        return next;
                    });
                    setTimeout(() => {
                        void textSnippetMovePicker(landed).catch(error =>
                            console.error("[text snippets]", error));
                    }, 0);
                })().catch(error => console.error("[text snippets]", error));
            })),
        });
        await textSnippetFocusRow(from);
    } catch (error) {
        glide.autocmds.remove("CommandLineExit", onExit);
        throw error;
    }
}

async function textSnippetMovePicker(row = 0): Promise<void> {
    const items = await textSnippetList();
    if (!items.length) {
        await glide.commandline.show({
            title: "Move saved text",
            options: [{
                label: "No saved text snippets",
                description: "Press Escape to close",
                matches: () => true,
                execute() {},
            }],
        });
        return;
    }

    const chosen = { current: false };
    const onExit = textSnippetMenuExit(chosen);
    glide.autocmds.create("CommandLineExit", onExit);

    try {
        await glide.commandline.show({
            title: "Move which saved text?",
            options: items.map((text, index) => textSnippetOption(text, index, () => {
                chosen.current = true;
                setTimeout(() => {
                    void textSnippetMoveDestination(index, text).catch(error =>
                        console.error("[text snippets]", error));
                }, 0);
            })),
        });
        await textSnippetFocusRow(Math.min(Math.max(row, 0), items.length - 1));
    } catch (error) {
        glide.autocmds.remove("CommandLineExit", onExit);
        throw error;
    }
}

glide.keymaps.set(["normal", "insert", "visual"], textSnippetSaveKey, async ({ tab_id }) => {
    if ((await glide.tabs.active()).id !== tab_id) return;
    const selected = await textSnippetSelection(tab_id);
    const text = selected || await navigator.clipboard.readText();
    if (!text) throw new Error("Nothing selected and the clipboard is empty.");
    await textSnippetStore(text);
}, { description: "Save selected text or clipboard to local snippet history" });

// myy mirrors yy's line selection, but saves locally without changing the clipboard.
glide.keymaps.set("normal", textSnippetYankLineKey, async ({ tab_id }) => {
    if ((await glide.tabs.active()).id !== tab_id) return;
    await glide.keys.send("<Home><S-End>", { skip_mappings: true });
    try {
        const text = await textSnippetSelection(tab_id);
        if (text) await textSnippetStore(text);
    } finally {
        await glide.keys.send("<Right>", { skip_mappings: true });
    }
}, { description: "Save current line to local text snippet history" });

// mdd mirrors dd: save the line, then remove its text and following newline.
// Save before editing, so a failed write leaves the line untouched.
glide.keymaps.set("normal", textSnippetDeleteLineKey, async ({ tab_id }) => {
    if ((await glide.tabs.active()).id !== tab_id) return;
    await glide.keys.send("<Home><S-End>", { skip_mappings: true });
    const text = await textSnippetSelection(tab_id);
    if (text) await textSnippetStore(text);
    await glide.keys.send(
        text ? "<Backspace><Delete>" : "<Delete>",
        { skip_mappings: true },
    );
}, { description: "Save current line to snippet history and delete it" });

// Replace Glide's built-in Ctrl+, blur mapping in Normal and Insert mode.
safeDel(["normal", "insert"], textSnippetPasteNewestKey);
for (const [key, index] of [
    [textSnippetPasteNewestKey, 0],
    [textSnippetPasteSecondKey, 1],
    [textSnippetPasteThirdKey, 2],
] as const) {
    glide.keymaps.set(["normal", "insert", "visual"], key, async ({ tab_id }) => {
        const text = (await textSnippetList())[index];
        if (text === undefined) throw new Error(`No saved snippet at position ${index + 1}.`);
        await textSnippetPaste(tab_id, text);
    }, { description: `Paste saved text snippet ${index + 1} from newest` });
}

// Remove the old `mo` / `mc` menu mappings and md1-md9 bulk-delete mappings.
// safeDel removes a prefix and its descendants, so do this before registering
// the new `mo*` family below.
safeDel("normal", `${textSnippetPrefix}o`);
safeDel("normal", `${textSnippetPrefix}c`);
for (let count = 1; count <= 9; count++) {
    safeDel("normal", `${textSnippetPrefix}d${count}`);
}

glide.keymaps.set("normal", textSnippetDeleteNewestKey, async () => {
    await textSnippetChange(items => items.length ? items.slice(1) : null);
}, { description: "Delete newest saved text snippet" });

glide.keymaps.set("normal", textSnippetDeleteAllKey, async () => {
    await textSnippetChange(items => items.length ? [] : null);
}, { description: "Clear all saved text snippets" });

// Register only in normal mode. Multi-key sequences in insert mode would
// intercept ordinary typing (e.g. typing "mod" would open the delete menu).
glide.keymaps.set("normal", textSnippetCopyKey, async ({ tab_id }) => {
    await textSnippetPicker(tab_id, "copy", "normal");
}, { description: "Pick saved text to copy to clipboard" });
glide.keymaps.set("normal", textSnippetPasteKey, async ({ tab_id }) => {
    await textSnippetPicker(tab_id, "paste", "normal");
}, { description: "Pick saved text to paste" });
glide.keymaps.set("normal", textSnippetDeleteKey, async ({ tab_id }) => {
    await textSnippetDeletePicker(tab_id);
}, { description: "Pick saved text to delete (menu stays open)" });
glide.keymaps.set("normal", textSnippetNewTabKey, async ({ tab_id }) => {
    await textSnippetPicker(tab_id, "open", "normal");
}, { description: "Open saved text in a new tab" });
glide.keymaps.set("normal", textSnippetMoveKey, async () => {
    await textSnippetMovePicker();
}, { description: "Move a saved snippet (menu stays open)" });

//Background Processes

//──────────────────────────────────────────────────────────────
// 1. URL bar → Insert mode
//──────────────────────────────────────────────────────────────
//
// Whenever the URL bar gains focus (click, Ctrl+L, Ctrl+K, F6, Alt+D,
// opening a new tab with <leader>n / Ctrl+T / tab_new...), switch to
// Insert mode.
//
// This is a one-time switch upon entering/opening the URL bar, NOT a lock:
// pressing Esc leaves you in Normal mode for as long as you stay in the bar.
//
// When you open a new tab while the URL bar was already focused in Normal
// mode from a previous tab (after Esc), Firefox keeps the same chrome input
// focused without re-firing a DOM focus event. We catch that via the UrlEnter
// autocmd so new tabs always default to Insert mode ready for typing.
//
// Ignore mode is left alone. It is a deliberate pass-through mode, and
// Glide does not leave it on focus changes.
//
// IMPORTANT - there is deliberately NO long-lived "the URL bar is focused"
// variable in this section. An earlier version had one (urlBarFocused). It
// was set to true for every new-tab URL even when the URL bar was not
// focused, and only a blur event could clear it - which cannot fire for an
// input that never had focus. It then stayed true until the next time the
// URL bar was focused and left, and Safe Enter (which steps aside while the
// URL bar is focused) sent a plain Enter on AI sites, submitting the prompt.
//
// Now nothing is remembered. "Is the URL bar focused?" is answered at the
// moment it is needed, from Firefox's own state:
//
//   1. The `focused` attribute Firefox puts on #urlbar in focus handling and
//      removes in blur handling. Your tcc / ts code already reads live chrome
//      attributes the same way (#trust-icon-container[open], panelopen).
//   2. A blur event that arrived after the latest focus event vetoes (1).
//      Firefox skips removing the attribute while the URL bar's result
//      context menu is open, but the blur event still fires.
//   3. Only for the Insert switch (never for Safe Enter): a focus event in
//      the last 500 ms counts as focused. Firefox focuses the URL bar WITHOUT
//      the attribute for the new-tab page's search hand-off ("hidden focus").
//
// Source: claude-fable-5.1-max

// The text field inside Firefox's URL bar.
const URLBAR_INPUT_ID = "urlbar-input";

// The element that carries Firefox's own `focused` attribute.
const URLBAR_ID = "urlbar";

// Re-assert Insert at these delays (ms) after the URL bar gains focus, in
// case a late Normal request from the previously focused element lands
// after ours. Bounded on purpose, so you can leave Insert afterwards.
const URLBAR_INSERT_RECHECK_MS = [0, 50, 150];

// A real focus event counts as "focused" for the Insert re-checks for this
// long. Longer than the re-check delays above, short enough that it can
// never outlive them in any way that matters.
const URLBAR_FOCUS_EVENT_WINDOW_MS = 500;

// Time of the latest real focus event on the URL bar input.
let urlBarFocusEventAt = 0;

// True once a blur event has arrived after the latest focus event.
let urlBarBlurredAfterFocus = false;

// Is the URL bar focused RIGHT NOW? Strict and live: no memory, so it can
// not get stuck. Used wherever a wrong "yes" is harmful (Safe Enter).
function urlBarFocusedNow(): boolean {
    const urlbar = document.getElementById(URLBAR_ID);

    if (!urlbar || !urlbar.hasAttribute("focused")) {
        return false;
    }

    // Firefox keeps the attribute while its result context menu is open,
    // but the input's blur event still fires.
    return !urlBarBlurredAfterFocus;
}

// A genuine focus event happened a moment ago and focus has not left since.
function urlBarRecentlyFocusedByEvent(): boolean {
    return (
        !urlBarBlurredAfterFocus &&
        urlBarFocusEventAt > 0 &&
        Date.now() - urlBarFocusEventAt < URLBAR_FOCUS_EVENT_WINDOW_MS
    );
}

// For Safe Enter: true when this key belongs to Firefox's URL bar, so the
// mapping must step aside and let it through untouched.
function urlBarOwnsKey(key: string): boolean {
    if (!urlBarFocusedNow()) {
        return false;
    }

    console.log(`[safe-enter] URL bar is focused, passing ${key} through to Firefox.`);

    return true;
}

// Schedule the Insert re-checks. Remembers nothing: every check decides
// from live evidence when it runs.
function triggerUrlBarInsert(): void {
    for (const delay of URLBAR_INSERT_RECHECK_MS) {
        setTimeout(() => {
            urlBarEnterInsert().catch((error) => {
                console.error("[urlbar] Failed to enter Insert:", error);
            });
        }, delay);
    }
}

async function urlBarEnterInsert(): Promise<void> {
    // Focus already left, e.g. Enter was pressed and the page took over, or
    // the URL bar was never focused (a new tab whose page took focus).
    if (!urlBarFocusedNow() && !urlBarRecentlyFocusedByEvent()) {
        return;
    }

    const mode = glide.ctx.mode;

    // Already there, or deliberately in pass-through mode.
    if (mode === "insert" || mode === "ignore") {
        return;
    }

    await glide.excmds.execute("mode_change insert");
}

function isNewTabUrl(url: string): boolean {
    const lower = url.toLowerCase();
    const customNewTab = (glide.o as any)?.newtab_url?.toLowerCase?.();
    return (
        lower === "about:newtab" ||
        lower === "about:home" ||
        lower === "about:blank" ||
        lower === "about:privatebrowsing" ||
        lower.startsWith("about:newtab") ||
        lower.startsWith("about:home") ||
        (customNewTab && lower === customNewTab)
    );
}

function hookUrlBar(attempt: number = 0): void {
    const input = document.getElementById(URLBAR_INPUT_ID);

    if (!input) {
        // The browser UI may not be mirrored into the config document yet.
        if (attempt < 20) {
            setTimeout(() => hookUrlBar(attempt + 1), 250);
        } else {
            console.warn(
                `[urlbar] #${URLBAR_INPUT_ID} not found, URL bar → Insert is inactive.`,
            );
        }

        return;
    }

    input.addEventListener(
        "focus",
        () => {
            urlBarFocusEventAt = Date.now();
            urlBarBlurredAfterFocus = false;

            triggerUrlBarInsert();
        },
        true,
    );

    input.addEventListener(
        "blur",
        () => {
            urlBarBlurredAfterFocus = true;
            urlBarFocusEventAt = 0;
        },
        true,
    );

    console.log("[urlbar] URL bar → Insert mode is active.");
}

// 1. Initial hook when config loads
glide.autocmds.create("ConfigLoaded", () => {
    hookUrlBar();
});

// 2. Tab changes / new tabs (covers <leader>n, Ctrl+T, tab_new)
// When a new tab is opened while the URL bar was already focused in Normal mode,
// Firefox keeps the input focused without re-firing a DOM focus event. The
// URL bar's live `focused` attribute still says so, so we catch that here and
// new tabs start in Insert mode. A new-tab URL on its own schedules the
// checks but changes nothing unless the URL bar really is focused.
glide.autocmds.create("UrlEnter", /./, ({ url }) => {
    if (isNewTabUrl(url) || urlBarFocusedNow()) {
        triggerUrlBarInsert();
    }
});
