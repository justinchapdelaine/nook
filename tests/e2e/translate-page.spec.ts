// Translate page, against the scripted fake engine (tests/e2e/fake-engine.ts),
// which "translates" by upper-casing each text.
import type { Page, Worker } from "@playwright/test";
import { expect, LONG_PARAGRAPH, nookTest as test } from "./fixtures";
import {
  bubble,
  download,
  indicator,
  PANEL_COLORS,
  panelColors,
  pickTranslatePage,
  pickTranslateSelection,
  pressIndicatorAction,
  settings,
} from "./translate-helpers";

const text = (page: Page, selector: string) => page.locator(selector).evaluate((e) => e.textContent ?? "");

/** Whether any element in the page is animating, as blocks being translated do. */
const animating = (page: Page) =>
  page.evaluate(() =>
    document
      .querySelectorAll("*")
      .values()
      .some((e) => e.getAnimations().length > 0),
  );

async function translateArticle(page: Page, serviceWorker: Worker, path = "/article") {
  await page.goto(`http://example.com${path}`);
  await pickTranslatePage(serviceWorker, page.url());
}

const finished = async (page: Page) => (await indicator(page))?.status ?? "";

test.beforeEach(async ({ serviceWorker }) => {
  await settings(serviceWorker, { targetLanguage: "en" });
});

test("the page is translated in place and put back exactly on Show original", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  const original = await page.evaluate(() => document.body.innerHTML);
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  expect(await indicator(page)).toEqual({ status: "Translated from French.", action: "Show original" });
  expect(await panelColors(page, "indicator")).toEqual(PANEL_COLORS);

  expect(await text(page, "#title")).toBe("LE CHAT ET LE CANAPÉ");
  expect(await text(page, "#plain")).toBe(
    "LE CHAT DORT SUR LE CANAPÉ DEPUIS CE MATIN, ET PERSONNE NE VEUT LE RÉVEILLER.",
  );
  expect(await text(page, "#item")).toBe("UNE COUVERTURE BIEN CHAUDE POUR LA NUIT");
  expect(await text(page, "#cell")).toBe("LE CHAT MANGE DEUX FOIS PAR JOUR");
  // Far below the first screen, and a long paragraph sent as several pieces and put back together.
  expect(await text(page, "#far")).toBe("LE CHAT SE RÉVEILLE ENFIN QUAND LE SOLEIL SE COUCHE SUR LA VILLE.");
  expect(await text(page, "#long")).toBe(LONG_PARAGRAPH.toUpperCase());
  // Formatting: the bold text and the link keep their own translation, and the link still goes where it did.
  const formatted = await page.locator("#formatted").evaluate((p) => ({
    text: p.textContent,
    bold: p.querySelector("b")?.textContent,
    link: p.querySelector("a")?.textContent,
    href: p.querySelector("a")?.getAttribute("href"),
    nodes: p.childNodes.length,
  }));
  expect(formatted).toEqual({
    text: "LE CHAT EST TRÈS FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER.",
    bold: "TRÈS",
    link: "LE VÉTÉRINAIRE",
    href: "/vet",
    nodes: 5,
  });
  // Items of a list laid out on one line are translated each in its own place, between the page's separators.
  expect([await text(page, "#ev1"), await text(page, "#ev2")]).toEqual([
    "LA GUERRE CIVILE AU SOUDAN",
    "LA COUPE DU MONDE DE FOOTBALL",
  ]);
  // Code, form fields and text already in English are left alone.
  expect(await text(page, "#code")).toBe('const chat = "endormi";');
  expect(await page.locator("#field").inputValue()).toBe("Le chat dort");
  expect(await text(page, "#quote")).toMatch(/^The cat has been asleep/);

  await pressIndicatorAction(page);
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(original);
  await expect.poll(() => indicator(page)).toBeNull();

  // Picked again, the page is translated again (from the page's cache, at once), and picked once more it is put back.
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(original);
});

test("blocks on screen go first, even after scrolling", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.locator("#far").scrollIntoViewIfNeeded();
  // Record the order blocks change in.
  await page.evaluate(() => {
    const order: string[] = [];
    Object.assign(window, { order });
    new MutationObserver((records) => {
      for (const r of records) {
        const id = (r.target.parentElement ?? (r.target as Element)).closest("[id]")?.id;
        if (id && !order.includes(id)) order.push(id);
      }
    }).observe(document.body, { subtree: true, characterData: true, childList: true });
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  const order = (await page.evaluate(() => (window as unknown as { order: string[] }).order)) as string[];
  expect(order[0]).toBe("far");
});

test("text the page adds or rewrites later is translated too", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await translateArticle(page, serviceWorker);
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await page.evaluate(() => {
    const added = document.createElement("p");
    added.id = "added";
    added.textContent = "Le chien arrive dans le jardin.";
    document.body.append(added);
    // A page re-rendering a translated paragraph with new text.
    const plain = document.querySelector("#plain")?.firstChild as Text;
    plain.data = "Le chat ouvre un œil.";
    // A page re-rendering one text node of a formatted paragraph: the rest goes back and the whole is translated again.
    const formatted = document.querySelector("#formatted")?.firstChild as Text;
    formatted.data = "Le chat est réveillé, ";
  });
  await expect
    .poll(() => text(page, "#formatted"))
    .toBe("LE CHAT EST RÉVEILLÉ, TRÈS FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER.");
  expect(await text(page, "#formatted b")).toBe("TRÈS");
  await expect.poll(() => text(page, "#added")).toBe("LE CHIEN ARRIVE DANS LE JARDIN.");
  await expect.poll(() => text(page, "#plain")).toBe("LE CHAT OUVRE UN ŒIL.");
  // Show original leaves the page's own new text alone.
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#added")).toBe("Le chien arrive dans le jardin.");
  expect(await text(page, "#plain")).toBe("Le chat ouvre un œil.");
  expect(await text(page, "#formatted")).toBe("Le chat est réveillé, très fatigué, dit le vétérinaire du quartier.");
});

test("a page rewriting several nodes of a translated block at once keeps all of its text on Show original", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await translateArticle(page, serviceWorker);
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // As a framework re-rendering "{count} files in {folder}" does: two of the paragraph's own nodes in one go.
  await page.evaluate(() => {
    const formatted = document.querySelector("#formatted") as HTMLParagraphElement;
    (formatted.querySelector("b")?.firstChild as Text).data = "un peu";
    (formatted.querySelector("a")?.firstChild as Text).data = "la voisine";
  });
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#formatted")).toBe("Le chat est un peu fatigué, dit la voisine du quartier.");
});

test("text the page keeps replacing, like a clock, is left alone after a few times", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await translateArticle(page, serviceWorker);
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // Each tick replaces the paragraph's text node, as `textContent = ...` does.
  for (let tick = 1; tick <= 5; tick++) {
    await page.evaluate((n) => {
      (document.querySelector("#far") as HTMLElement).textContent = `Mis à jour il y a ${n} minutes par le chat.`;
    }, tick);
    await expect.poll(() => finished(page)).toBe("Translated from French.");
  }
  // Time for a translation to land, were one on its way.
  await page.waitForTimeout(1000);
  expect(await text(page, "#far")).toBe("Mis à jour il y a 5 minutes par le chat.");
});

test("Cancel stops translating and keeps what is done; blocks being translated pulse", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  // Every reply takes a second.
  await page.evaluate(() => {
    for (const p of document.querySelectorAll("p, li, td, h1")) (p.lastChild as Text).appendData(" wait");
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(async () => (await indicator(page))?.action).toBe("Cancel");
  await expect.poll(() => animating(page)).toBe(true);
  await expect.poll(() => text(page, "#plain")).toMatch(/WAIT$/);
  await pressIndicatorAction(page);
  await expect.poll(() => finished(page)).toBe("Stopped.");
  expect(await indicator(page)).toEqual({ status: "Stopped.", action: "Show original" });
  // The page rewrites a translated paragraph after the cancel; Show original must keep the page's text.
  await page.evaluate(() => {
    (document.querySelector("#plain")?.firstChild as Text).data = "Nouveau texte wait";
  });
  expect(await text(page, "#far")).toMatch(/^Le chat/);
  await page.waitForTimeout(1500);
  expect(await text(page, "#far")).toMatch(/^Le chat/);
  expect(await animating(page)).toBe(false);
  await pressIndicatorAction(page);
  expect(await text(page, "#plain")).toBe("Nouveau texte wait");
});

test("a text's line breaks stay, for lists and for sentences that run over them", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => {
    // "merge" makes the fake answer on one line, as the model does for a sentence broken over several.
    document.querySelector("#plain")?.insertAdjacentHTML(
      "afterend",
      `<p id="list" style="white-space: pre-line">Contenu du colis\n - une couverture\n - <a href="/bol">un bol</a>\n\nLe chat est vendu à part</p>
       <p id="wrapped">Le chat merge dort<br>sur le <b>grand canapé</b><br>du salon</p>`,
    );
  });
  const original = await page.evaluate(() => document.body.innerHTML);
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  const html = (selector: string) => page.locator(selector).evaluate((e) => e.innerHTML);
  expect(await html("#list")).toBe(
    'CONTENU DU COLIS\n - UNE COUVERTURE\n - <a href="/bol">UN BOL</a>\n\nLE CHAT EST VENDU À PART',
  );
  expect(await html("#wrapped")).toBe("LE CHAT MERGE DORT<br>SUR LE <b>GRAND CANAPÉ</b><br>DU SALON");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(original);
});

test("a list with lines that couldn't be translated gets the others, and the note counts it", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => {
    document
      .querySelector("#plain")
      ?.insertAdjacentHTML("afterend", `<p id="list">- une couverture<br>- un bol<br>- le chat lost</p>`);
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French. 1 part couldn't be translated.");
  const list = await page.locator("#list").textContent();
  expect(list).toContain("- UNE COUVERTURE");
  expect(list).toContain("- le chat lost");
});

test("a translation that loses its tags goes in as plain text, then gets its links back where their words are found", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => document.querySelector("#formatted")?.append(" droptags"));
  const original = await page.evaluate(() => document.body.innerHTML);
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  const formatted = () =>
    page.locator("#formatted").evaluate((p) => ({
      text: p.textContent,
      bold: p.querySelector("b")?.textContent,
      link: p.querySelector("a")?.textContent,
    }));
  // The link's and the bold text's words, translated on their own, are found in the translation, and wrapped again.
  await expect.poll(formatted).toEqual({
    text: "LE CHAT EST TRÈS FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER. DROPTAGS",
    bold: "TRÈS",
    link: "LE VÉTÉRINAIRE",
  });
  await pickTranslatePage(serviceWorker, page.url());
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(original);
});

test("a footnote's number gets its link back without being sent to be translated", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  const warnings: string[] = [];
  page.on("console", (message) => warnings.push(message.text()));
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => {
    document.body.innerHTML =
      '<p id="note">Le chat dort <b>profondément</b> au temple<sup><a href="#n">18</a></sup> droptags.</p>';
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // The bold words are sent on their own, as they changed in the translation.
  await expect.poll(() => text(page, "#note b")).toBe("PROFONDÉMENT");
  expect(await text(page, "#note a")).toBe("18");
  expect(await text(page, "#note")).toBe("LE CHAT DORT PROFONDÉMENT AU TEMPLE18 DROPTAGS.");
  // The fake model refuses a bare number, which Nook would warn of.
  expect(warnings.filter((text) => text.includes("Nook"))).toEqual([]);
});

test("a translated block the page removed can be freed, and one it kept goes back on Show original", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await translateArticle(page, serviceWorker);
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // As a feed does: one block is dropped for good, the other taken out to be shown again later.
  const blocks = await page.evaluateHandle(() => {
    const [dropped, kept] = ["#plain", "#formatted"].map((id) => document.querySelector(id) as Element);
    const refs = { dropped: new WeakRef(dropped as Element), kept: kept as Element };
    dropped?.remove();
    kept?.remove();
    return refs;
  });
  const cdp = await page.context().newCDPSession(page);
  await expect
    .poll(
      async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        return blocks.evaluate(({ dropped }) => dropped.deref() === undefined);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await blocks.evaluate(({ kept }) => document.body.append(kept));
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#formatted")).toBe("Le chat est très fatigué, dit le vétérinaire du quartier.");
});

test("a page replacing the bold text of a block that went in as plain text gets the whole block again, once", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  // As above: the whole translation goes in the paragraph's first text node, and the bold text's node is left empty.
  await page.evaluate(() => document.querySelector("#formatted")?.append(" droptags très le vétérinaire"));
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // `textContent = ...` replaces the bold text's node rather than rewriting it.
  await page.evaluate(() => {
    (document.querySelector("#formatted b") as HTMLElement).textContent = "un peu";
  });
  // The old translation, which has "TRÈS" in it, doesn't stay beside the new text.
  await expect
    .poll(() => text(page, "#formatted"))
    .toBe("LE CHAT EST UN PEU FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER. DROPTAGS TRÈS LE VÉTÉRINAIRE");
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#formatted")).toBe(
    "Le chat est un peu fatigué, dit le vétérinaire du quartier. droptags très le vétérinaire",
  );
});

test("a page taking out the node that holds a plain-text translation gets the block back and translated again", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => document.querySelector("#formatted")?.append(" droptags très le vétérinaire"));
  const original = await text(page, "#formatted");
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // The whole translation sits in a node Nook added first in the paragraph; the page takes it out, as normalize() can.
  await page.evaluate(() => document.querySelector("#formatted")?.firstChild?.remove());
  await expect.poll(() => text(page, "#formatted")).toBe(original.toUpperCase());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#formatted")).toBe(original);
});

test("spaces emptied in a translated block come back when the page writes into one, and on Show original", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  // Two no-break spaces in nodes of their own, which the plain-text translation doesn't need.
  await page.evaluate(() => {
    const formatted = document.querySelector("#formatted") as HTMLElement;
    formatted.innerHTML = "Le <b>chat</b>&nbsp;<i>noir</i>&nbsp;<u>dort</u> droptags sur le canapé du salon";
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await page.evaluate(() => {
    (document.querySelector("#formatted b")?.nextSibling as Text).data = " gris et ";
  });
  await expect
    .poll(() => text(page, "#formatted"))
    .toMatch(/^LE CHAT GRIS ET NOIR\sDORT DROPTAGS SUR LE CANAPÉ DU SALON$/);
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#formatted")).toBe("Le chat gris et noir\u00a0dort droptags sur le canapé du salon");
});

test("a block with many links gets them all back", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => {
    const p = document.querySelector("#formatted");
    if (!p) return;
    p.innerHTML = "";
    for (const word of ["un", "deux", "trois", "quatre", "cinq", "six"]) {
      const a = document.createElement("a");
      a.href = `/${word}`;
      a.textContent = word;
      p.append(a, " et ");
    }
    p.append("droptags");
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect
    .poll(() => page.locator("#formatted a").evaluateAll((links) => links.map((a) => a.textContent)))
    .toEqual(["UN", "DEUX", "TROIS", "QUATRE", "CINQ", "SIX"]);
  await expect.poll(() => finished(page)).toBe("Translated from French.");
});

test("neighbouring links that read as one phrase each get their own words back", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => {
    const p = document.querySelector("#formatted") as HTMLElement;
    p.innerHTML = `Le <a href="/chat">chat</a> <a href="/noir">noir</a> dort.`;
  });
  const original = await page.evaluate(() => document.body.innerHTML);
  await pickTranslatePage(serviceWorker, page.url());
  // They are sent as one link; the words of each, translated on their own, then tell them apart.
  await expect
    .poll(() => page.locator("#formatted a").evaluateAll((links) => links.map((a) => a.textContent)))
    .toEqual(["CHAT", "NOIR"]);
  expect(await text(page, "#formatted")).toBe("LE CHAT NOIR DORT.");
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(original);
});

test("links whose words can't be found once stay out, and the translation goes in as plain text", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  // The words of the link and the bold text now occur twice, so neither can be placed.
  await page.evaluate(() => document.querySelector("#formatted")?.append(" droptags très le vétérinaire"));
  const original = await page.evaluate(() => document.body.innerHTML);
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  const formatted = await page.locator("#formatted").evaluate((p) => ({
    first: p.firstChild?.nodeType === Node.TEXT_NODE ? p.firstChild.textContent : null,
    bold: p.querySelector("b")?.textContent,
    link: p.querySelector("a")?.textContent,
  }));
  expect(formatted).toEqual({
    first: "LE CHAT EST TRÈS FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER. DROPTAGS TRÈS LE VÉTÉRINAIRE",
    bold: "",
    link: "",
  });
  await pickTranslatePage(serviceWorker, page.url());
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(original);

  // A page writing into the text node Nook added makes that text the page's, which Show original leaves alone.
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  await page.evaluate(() => {
    const added = document.querySelector("#formatted")?.firstChild as Text;
    added.data = "Le chat est réveillé. droptags";
  });
  await expect.poll(() => text(page, "#formatted")).toBe("LE CHAT EST RÉVEILLÉ. DROPTAGS");
  await pickTranslatePage(serviceWorker, page.url());
  expect(await text(page, "#formatted")).toBe("Le chat est réveillé. droptags");
});

test("a translation that loses a tag with its words is translated again without tags", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => document.querySelector("#formatted")?.append(" dropwords"));
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  // The reply with tags lost "le vétérinaire"; the second one, without tags, keeps every word.
  expect(await text(page, "#formatted")).toBe("LE CHAT EST TRÈS FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER. DROPWORDS");
  // Its link then comes back, found in that translation.
  await expect.poll(() => page.locator("#formatted a").textContent()).toBe("LE VÉTÉRINAIRE");
});

test("a translation that copies Nook's prompt is made again without tags, and the prompt never shows", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => document.querySelector("#formatted")?.append(" leak"));
  await pickTranslatePage(serviceWorker, page.url());
  // The copied prompt streams until the reply's length limit, which takes a few seconds.
  await expect.poll(() => finished(page), { timeout: 20_000 }).toBe("Translated from French.");
  expect(await text(page, "#formatted")).toBe("LE CHAT EST TRÈS FATIGUÉ, DIT LE VÉTÉRINAIRE DU QUARTIER. LEAK");
  // Its link then comes back, found in that translation.
  await expect.poll(() => page.locator("#formatted a").textContent()).toBe("LE VÉTÉRINAIRE");
});

test("a translation that drifts into another language's script is asked for once more", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => document.querySelector("#plain")?.append(" stray"));
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  expect(await text(page, "#plain")).toMatch(/^LE CHAT DORT.*STRAY$/);
  expect(await page.evaluate(() => /\p{Script=Han}/u.test(document.body.textContent ?? ""))).toBe(false);
});

test("a translation handed back still in the source language is asked for once more", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  await page.evaluate(() => document.querySelector("#plain")?.append(" Echo"));
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  expect(await text(page, "#plain")).toBe(
    "LE CHAT DORT SUR LE CANAPÉ DEPUIS CE MATIN, ET PERSONNE NE VEUT LE RÉVEILLER. ECHO",
  );
});

test("a page already in the target language isn't translated", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await translateArticle(page, serviceWorker, "/english");
  await expect.poll(() => finished(page)).toBe("This page is already in English.");
  expect(await text(page, "#text")).toMatch(/^The cat/);
  // Asking again replaces the indicator rather than stacking another on it.
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("This page is already in English.");
  const panels = await page.evaluate(
    () => [...document.documentElement.children].filter((e) => e.shadowRoot === null && e.tagName === "DIV").length,
  );
  expect(panels).toBe(1);
});

test("short text on a page that says it is in the target language is translated, from no named language", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/english");
  // Each text too short to detect: only the lang attribute, naming the target, says anything.
  await page.evaluate(() => {
    document.body.innerHTML = '<p id="one">Le chat dort.</p><p id="two">Le chien mange.</p>';
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Translated.");
  expect(await text(page, "#one")).toBe("LE CHAT DORT.");
  expect(await text(page, "#two")).toBe("LE CHIEN MANGE.");
});

test("a page with nothing to translate says so", async ({ page, extensionId, serviceWorker }) => {
  await download(page, extensionId);
  await page.goto("http://example.com/english");
  await page.evaluate(() => {
    document.body.innerHTML = '<pre><code>const chat = "endormi";</code></pre>';
  });
  await pickTranslatePage(serviceWorker, page.url());
  await expect.poll(() => finished(page)).toBe("Nothing on this page needed translating.");
});

test("translating a page before the model is downloaded opens the setup page", async ({
  context,
  page,
  serviceWorker,
}) => {
  const opened = context.waitForEvent("page", (p) => p.url().endsWith("/setup.html"));
  await translateArticle(page, serviceWorker);
  await opened;
  await expect.poll(() => finished(page)).toContain("needs to download a model");
  expect(await text(page, "#title")).toBe("Le chat et le canapé");
});

test("a selection of several paragraphs is translated one paragraph at a time", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  // "merge" makes the fake put a reply's paragraphs on one line, as small models do when sent them together.
  await page.goto("http://example.com/french");
  await page.evaluate(() => {
    const p = document.querySelector("#text") as HTMLParagraphElement;
    p.insertAdjacentHTML("afterend", '<p id="second">Le chien merge dort aussi dans le jardin.</p>');
    p.append(" merge");
    const range = document.createRange();
    range.setStartBefore(p);
    range.setEndAfter(document.querySelector("#second") as Element);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await pickTranslateSelection(serviceWorker, page.url());
  await expect.poll(async () => (await bubble(page))?.status).toBe("Translated from French");
  expect((await bubble(page))?.text).toMatch(/LE RÉVEILLER\. MERGE\n+LE CHIEN MERGE DORT AUSSI DANS LE JARDIN\.$/);
});

test("Translate page in the toolbar menu translates the active tab", async ({ page, context, extensionId }) => {
  await download(page, extensionId);
  await page.goto("http://example.com/article");
  // The menu opens as a popup over the active tab on a real click; here it is
  // a background tab, so the article stays the active one.
  const menu = await context.newPage();
  await menu.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.bringToFront();
  await menu.getByRole("button", { name: /Translate page/ }).click();
  await expect.poll(() => finished(page)).toBe("Translated from French.");
  expect(await text(page, "#title")).toBe("LE CHAT ET LE CANAPÉ");
});

test("an SVG file open in a tab says on the badge that it can't be translated", async ({
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  await page.goto("http://example.com/drawing.svg");
  for (const pick of [pickTranslatePage, pickTranslateSelection]) {
    await serviceWorker.evaluate(() => chrome.action.setBadgeText({ text: "" }));
    await pick(serviceWorker, page.url());
    await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({}))).toBe("!");
    expect(await serviceWorker.evaluate(() => chrome.action.getTitle({}))).toContain("can't translate on this page");
  }
});

test("a page being translated waits for a download started meanwhile, then carries on", async ({
  context,
  page,
  extensionId,
  serviceWorker,
}) => {
  await download(page, extensionId);
  const article = await context.newPage();
  await article.goto("http://example.com/article");
  await article.evaluate(() => {
    for (const n of [1, 2, 3]) {
      const added = document.createElement("p");
      added.id = `slow${n}`;
      added.textContent = `Le chat slow dort ici ${n}.`;
      document.body.prepend(added);
    }
  });
  await pickTranslatePage(serviceWorker, article.url());
  await expect.poll(() => finished(article)).toMatch(/^Translating/);
  await page.getByRole("radio", { name: /Basic/ }).check();
  await page.getByRole("button", { name: "Download" }).click();
  await expect.poll(() => finished(article)).toBe("Waiting for Nook's AI model to finish downloading…");
  await expect.poll(() => finished(article), { timeout: 20_000 }).toBe("Translated from French.");
  expect(await text(article, "#slow1")).toBe("LE CHAT SLOW DORT ICI 1.");
});
