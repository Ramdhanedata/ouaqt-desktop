/* First, before any other module reads a switch: see lockdown.ts. */
import "./lockdown";
import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfiguration } from "./config/load";
import { integrityIsGood, migrate, openDatabase, readMigrations } from "./db/open";
import { deviceIdOf } from "./db/rows";
import { adoptImportedBatches, listProducts, searchProducts } from "./db/products";
import { recentSales } from "./db/sales";
import { automaticBackup } from "./backup";
import { registerScreens, type Context } from "./ipc";
import { registerTrades } from "./ipc-trades";
import { activateAndWalk, DEMO, demoFolder, fixtureFor, prepareDemoFolder, seedDemo, walkLicence, walkTill, walkTrade } from "./demo";
import { seedCover } from "./demo-seed";
import { coverPayers } from "@app-ui/config";
import { applyActivation, applyRefresh } from "./licence/apply";
import { thisMachine } from "./licence/fingerprint";
import { downloadedTrade, registerShop, type ShopDetails } from "./licence/register";
import { activate, apiOrigin, payInfoFrom, refresh, sendScreenshot, type OtherShop, type Proof } from "./licence/network";
import { claimLinks, onToken } from "./licence/protocol";
import { licenceState, maySell } from "./licence/state";
import { startSync } from "./sync/client";
import { tryKeptChanges, watchChanges } from "./db/sync";
import { wasJustRestored } from "./backup";
import { readDeviceToken } from "./licence/store";
import { watchForUpdates } from "./updates";
import { markInstalledIcon, wearTradeIcon } from "./icon";
import { getSetting, setSetting } from "./db/rows";
import { folderFor, folderOfShop, makeFolder, openFolder, rememberOpen, shopsOnComputer } from "./shops";

/*
 * The main process: the database, the configuration, and one window.
 *
 * Nothing here reaches the network. Activation and refresh arrive in D2, and
 * when they do they will live in one file that can be read on its own, so
 * that "no code path sends business data anywhere" stays something anybody
 * can check rather than something we assert.
 */

const isDev = Boolean(process.env.OUAQT_DEV_URL);

/*
 * A test run can point the app at a folder of its own. Nothing an owner
 * installs sets this.
 */
if (process.env.OUAQT_DATA_FOLDER) app.setPath("userData", process.env.OUAQT_DATA_FOLDER);
/*
 * The app is called Diwan since 2026-11-30, and Electron would name its data
 * folder after it. Every shop's books stay in the folder they have always
 * been in, named OUAQT (%APPDATA%\\OUAQT, ~/Library/Application Support/OUAQT),
 * so an update finds them and a new install uses the same place.
 */
else app.setPath("userData", join(app.getPath("appData"), "OUAQT"));

/* A test build says so in its own window. Set at build time. */
declare const __OUAQT_TEST_BUILD__: boolean;
const TEST_BUILD = typeof __OUAQT_TEST_BUILD__ === "boolean" ? __OUAQT_TEST_BUILD__ : true;

/*
 * One copy of the app, and the ouaqt:// link handed to it. Claimed before
 * anything else, because a second copy must pass its link on and leave.
 */
const primary = DEMO ? true : claimLinks();

/*
 * Demo mode moves the whole data folder aside before anything opens it, so
 * nothing it writes can reach a real shop's database. See demo.ts.
 */
if (DEMO) {
  const folder = demoFolder(app.getPath("userData"));
  app.setPath("userData", folder);
  prepareDemoFolder(folder, fixtureFor(process.cwd()));
}

/*
 * The open shop's folder: its database, its configuration, its licence and
 * its backups. The app's own folder for the first shop this computer ever
 * opened, a folder of its own for any other (electron/shops.ts).
 */
let shopFolder: string | null = null;
function dataFolder(): string {
  return shopFolder ?? app.getPath("userData");
}

function migrationsFolder(): string {
  /* Packaged, the sql files sit beside the compiled main process. */
  return isDev
    ? join(process.cwd(), "electron", "db", "migrations")
    : join(__dirname, "migrations");
}

let database: ReturnType<typeof openDatabase> | null = null;
let deviceId = "";
let mainWindow: BrowserWindow | null = null;

function databaseFile(): string {
  return join(dataFolder(), "ouaqt.db");
}

/* The open shop's database, brought to the schema this version expects. */
function openShopDatabase() {
  database = openDatabase(databaseFile());

  const ran = migrate(database, readMigrations(migrationsFolder()));
  if (ran.length > 0) console.log("migrations applied:", ran.join(", "));
  if (!integrityIsGood(database)) {
    console.error("the database did not pass its integrity check");
  }
  deviceId = deviceIdOf(database);
  watchChanges(database);
  if (wasJustRestored(dataFolder())) setSetting(database, "sync_ready", "0");
  tryKeptChanges(database);

  /* A database from 0.1 gets real batches for what it imported. */
  const adopted = adoptImportedBatches(database, deviceId);
  if (adopted > 0) console.log("batches adopted from the import:", adopted);
}

function closeShopDatabase() {
  database?.close();
  database = null;
}

function start() {
  /* The shop that was open last time; a demo keeps to its own folder. */
  if (!DEMO) shopFolder = openFolder(app.getPath("userData"));
  openShopDatabase();
  const database = open();

  if (DEMO) {
    const configuration = loadConfiguration(join(dataFolder(), "configuration.json"));
    if (configuration.ok) seedDemo(database, deviceId, configuration.configuration.pack, { empty: process.env.OUAQT_DEMO_EMPTY === "1" });
    /* A conventionnée demo pharmacy: its funds' shares and a few claims, as on the website's preview. */
    if (configuration.ok && process.env.OUAQT_DEMO_EMPTY !== "1") seedCover(database, deviceId, coverPayers(configuration.configuration));
    /* A demo can open in dark, for pictures of every screen that way. */
    setSetting(database, "ui_theme", process.env.OUAQT_DEMO_THEME === "dark" ? "dark" : "light");
    /* A demo has its language already, unless the walk is to show the first launch. */
    if (process.env.OUAQT_DEMO_FIRST_LAUNCH !== "1") {
      setSetting(database, "ui_language", process.env.OUAQT_DEMO_LANG === "ar" ? "ar" : configuration.ok ? configuration.configuration.language.app : "fr");
    }
  }
}

/*
 * The two things chosen on this computer rather than for the shop: the
 * language the screens speak, picked once on the first launch and changed in
 * Settings, and light or dark. Kept in the shop's own database, so an update
 * never resets them and a backup carries them. Allowed even when the
 * licence has run out: choosing a language is never a sale.
 */
const LANGUAGES = ["fr", "ar", "en"] as const;
type UiLanguage = (typeof LANGUAGES)[number];

function readPreferences() {
  const db = open();
  const language = getSetting(db, "ui_language");
  return {
    language: (LANGUAGES as readonly string[]).includes(language ?? "") ? (language as UiLanguage) : null,
    theme: getSetting(db, "ui_theme") === "dark" ? ("dark" as const) : ("light" as const),
  };
}

ipcMain.handle("prefs:read", () => readPreferences());

/*
 * "trial:3", "expired_trial", "active:3" (a paid licence ending in three
 * days), "renewal_due" or "expired", for pictures of each of those screens.
 */
function demoLicence(pretend: string | undefined) {
  if (!pretend) return { kind: "demo" as const };
  const [status, days] = pretend.split(":");
  const ended = status === "expired_trial" || status === "expired";
  const paid = status === "active" || status === "renewal_due" || status === "expired";
  /* OUAQT_DEMO_SERIAL puts a real test shop's serial in the picture, so its QR code can be scanned and paid. */
  if (ended && !getSetting(open(), "serial")) setSetting(open(), "serial", process.env.OUAQT_DEMO_SERIAL || "DEMO2026");
  if (ended && !getSetting(open(), "support_whatsapp")) setSetting(open(), "support_whatsapp", "22200000000");
  /* The apps and the prices as the website sends them, so the picture shows every step. */
  if (ended && !getSetting(open(), "pay_info")) {
    setSetting(
      open(),
      "pay_info",
      JSON.stringify({
        payTo: [
          { app: "bankily", name: "Bankily", nameArabic: "بنكيلي", number: "38087272" },
          { app: "masrvi", name: "Masrvi", nameArabic: "مصرفي", number: "38087272" },
          { app: "sedad", name: "SEDAD", nameArabic: "السداد", number: "38087272" },
          { app: "bimbank", name: "BimBank", nameArabic: "بيم بانك", number: "38087272" },
          { app: "click", name: "Click", nameArabic: "كليك", number: "38087272" },
        ],
        /* As the website sent them on 2026-11-13. */
        prices: [
          { plan: "annual", amount: 1500000 }, // not-a-rule: the website's prices, copied for a picture
          { plan: "semiannual", amount: 750000 },
          { plan: "quarterly", amount: 350000 },
          { plan: "bimonthly", amount: 230000 },
          { plan: "monthly", amount: 130000 },
        ],
      })
    );
  }
  const day = 86_400_000; // not-a-rule: a day, for invented dates
  const left = Number(days ?? 3);
  const endsAt = new Date(Date.now() + (status === "renewal_due" ? -2 : ended ? -1 : left) * day);
  const known = ["trial", "expired_trial", "active", "renewal_due", "expired"] as const;
  return {
    kind: "ok" as const,
    businessName: "Demo",
    plan: paid ? "annual" : "trial",
    status: known.find((one) => one === status) ?? ("trial" as const),
    clockWrong: false,
    canSell: !ended,
    daysLeft: ended || status === "renewal_due" ? 0 : left,
    startsAt: new Date(endsAt.getTime() - (paid ? 365 : 3) * day).toISOString(), // not-a-rule: invented dates for a picture, a 3-day trial as the website gives (2026-12-02)
    endsAt: endsAt.toISOString(),
    graceUntil: paid ? new Date(endsAt.getTime() + 30 * day).toISOString() : null, // not-a-rule: the grace setting's usual value
    trialSummaryDays: 1, // not-a-rule: the website's setting since 2026-12-02
  };
}

/*
 * The shop's numéro de série, as this computer last heard it, to show and
 * copy when the trial ends. Written with no hyphen since 2026-10-03; one kept
 * from before has it taken out, and is the same number.
 */
function shownSerial(): string | null {
  const serial = getSetting(open(), "serial");
  return serial ? serial.replace(/[\s-]/g, "") : null;
}
ipcMain.handle("licence:serial", () => shownSerial());

/*
 * The website's payment page, in the language the screens speak. Built here
 * from the site this build activates against: the screens cannot hand over
 * an address, only a language.
 */
function payAddress(language: unknown): string {
  const lang = language === "ar" || language === "en" ? language : "fr";
  return `${apiOrigin()}/${lang}/${lang === "fr" ? "payer" : "pay"}`;
}

/*
 * With his serial after the #, the page finds his shop by itself: he picks
 * his app and sends the screenshot, nothing to type. The # part never
 * reaches the website's server, and the page takes it off the address.
 */
/*
 * The website's builder, in the owner's language: where his software's link
 * leads, and where a computer with no shop yet sends him to find it. Built
 * here from the language alone, so the screens cannot hand over a URL.
 */
function builderAddress(language: unknown): string {
  const lang = language === "ar" || language === "en" ? language : "fr";
  return `${apiOrigin()}/${lang}/${lang === "fr" ? "creer-mon-logiciel" : "build-my-software"}`;
}
ipcMain.handle("open:site", (_event, language: unknown) => {
  void shell.openExternal(builderAddress(language));
});

ipcMain.handle("open:pay", (_event, language: unknown, withSerial: unknown) => {
  const serial = withSerial === true ? shownSerial() : null;
  void shell.openExternal(payAddress(language) + (serial ? `#${encodeURIComponent(serial)}` : ""));
});

/*
 * Where to send the money for a shop that has not yet heard from a website
 * that says so: the payment page's own number, with no app named and no
 * amount. The next refresh brings the real ones.
 */
const PAY_TO_FALLBACK = [{ app: "", name: "", nameArabic: "", number: "38087272" }]; // not-a-rule: the payment page's number on 2026-10-03, until the website sends it

function storedPayInfo() {
  try {
    return payInfoFrom(JSON.parse(getSetting(open(), "pay_info") ?? "null"));
  } catch {
    return null;
  }
}

/*
 * What the end-of-trial window shows him: the address to open on his phone,
 * written the short way, OUAQT's WhatsApp, and where to send the money and
 * how much, all as the last check sent them.
 */
ipcMain.handle("licence:payHelp", (_event, language: unknown) => {
  const serial = shownSerial();
  const pay = storedPayInfo();
  return {
    payAddress: payAddress(language).replace(/^https?:\/\//, ""),
    /* For the QR code his phone scans: the page opens on his shop, nothing to type. */
    payLink: serial ? `${payAddress(language)}#${encodeURIComponent(serial)}` : null,
    supportWhatsapp: getSetting(open(), "support_whatsapp"),
    payTo: pay?.payTo.length ? pay.payTo : PAY_TO_FALLBACK,
    prices: pay?.prices ?? [],
  };
});

ipcMain.handle("prefs:write", (_event, next: { language?: unknown; theme?: unknown }) => {
  const db = open();
  if (typeof next?.language === "string" && (LANGUAGES as readonly string[]).includes(next.language)) {
    setSetting(db, "ui_language", next.language);
  }
  if (next?.theme === "light" || next?.theme === "dark") setSetting(db, "ui_theme", next.theme);
  return readPreferences();
});

/*
 * Everything the screens may ask the machine to do.
 *
 * Each handler is a few lines that hand straight to a database module. No
 * handler here reaches the network, and there is no handler that sends a
 * sale, a movement or a debt anywhere: the list being this short is what
 * makes that something anybody can check.
 */
function open() {
  if (!database) throw new Error("the database is not open");
  return database;
}

/*
 * Diwan's own icon, the same blue tile as Mizan's, for every trade
 * (2026-11-30, Elboumby: one identity for anyone who downloads Diwan). It goes
 * on the window every time, and once on the shortcuts or in Applications
 * (electron/icon.ts), which also brings back the Diwan tile on a computer that
 * an older version had given its trade's icon. Never in a demo, a walk or a
 * smoke test, which run on somebody's own machine.
 */
const APP_ICON = "diwan";

function applyTradeIcon() {
  if (DEMO || SMOKE || !database) return;
  const loaded = loadConfiguration(join(dataFolder(), "configuration.json"));
  if (!loaded.ok) return;
  const pack = APP_ICON;
  wearTradeIcon(mainWindow, pack);
  if (getSetting(open(), "icon_pack") === pack) return;
  void markInstalledIcon(pack).then((changed) => {
    if (changed) setSetting(open(), "icon_pack", pack);
  });
}

/* The app's own screens: its file on disk, or the development server in a development run. */
function ownPage(url: string): boolean {
  if (process.env.OUAQT_DEV_URL) return url.startsWith(process.env.OUAQT_DEV_URL);
  return url.startsWith("file://") && decodeURIComponent(url).includes(join("renderer", "index.html").replace(/\\/g, "/"));
}

function createWindow() {
  const window = new BrowserWindow({
    title: TEST_BUILD ? "Diwan, version de test" : "Diwan",
    /* The screens' own ivory, so the window never flashes white while it loads. */
    backgroundColor: "#f0eee6",
    width: 1366,
    height: 768,
    /* The size of the shop laptops this runs on, so nothing is designed
       for a screen the client does not have. */
    minWidth: 1024,
    minHeight: 640,
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      /* The preload is one bundled file that needs only Electron itself, so the screens can run sandboxed, like the print windows. */
      sandbox: true,
      /* A walk runs in a window without focus; it must still paint. */
      backgroundThrottling: !process.env.OUAQT_WALK,
    },
  });

  /* OUAQT_WALK=folder walks the till in demo mode and leaves pictures there. */
  const walk = process.env.OUAQT_WALK;

  /*
   * A walk runs on somebody's desktop while they are working. It must not
   * take their focus, and a real click landing on it must not become a line
   * on the ticket: only the walk's own presses may touch the till.
   */
  mainWindow = window;

  /*
   * The window shows our screens and nothing else: no link, dropped file or
   * redirect may take it to another page, where the app's bridge would be
   * in a stranger's hands, and no page may open a window of its own.
   * WhatsApp and the payment page open in the owner's browser, through
   * handlers that build their address themselves.
   */
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!ownPage(url)) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (!ownPage(url)) event.preventDefault();
  });

  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });

  window.once("ready-to-show", () => {
    applyTradeIcon();
    if (walk && (DEMO || process.env.OUAQT_DATA_FOLDER)) {
      window.setIgnoreMouseEvents(true);
      window.showInactive();
    } else {
      window.show();
    }
  });

  const charge = process.env.OUAQT_DEMO_LANG === "ar" ? "تحصيل" : "Encaisser";
  if (DEMO && walk && database) {
    const open = database;
    const loaded = loadConfiguration(join(dataFolder(), "configuration.json"));
    const pack = loaded.ok ? loaded.configuration.pack : "pharmacy";
    window.webContents.once("did-finish-load", () => {
      const language = process.env.OUAQT_DEMO_LANG === "ar" ? "ar" : "fr";
      const run = process.env.OUAQT_DEMO_LICENCE
        ? walkLicence(window, walk, language)
        : pack === "pharmacy"
          ? walkTill(window, open, walk, charge)
          : walkTrade(window, open, walk, pack, language);
      void run.finally(() => app.quit());
    });
  } else if (walk && process.env.OUAQT_DATA_FOLDER && database) {
    /*
     * An activation walk, only ever in a data folder named for it, so it can
     * never run against a real shop's profile.
     */
    const open = database;
    window.webContents.once("did-finish-load", () => {
      void activateAndWalk(window, open, walk, process.env.OUAQT_WALK_SERIAL ?? null, charge).finally(() =>
        app.quit()
      );
    });
  }

  if (process.env.OUAQT_DEV_URL) {
    void window.loadURL(process.env.OUAQT_DEV_URL);
  } else {
    void window.loadFile(join(__dirname, "..", "renderer", "index.html"));
  }
}

ipcMain.handle("configuration:read", () => {
  return loadConfiguration(join(dataFolder(), "configuration.json"));
});

ipcMain.handle("database:state", () => {
  if (!database) return { ready: false, tables: 0 };
  const tables = database
    .prepare("select count(*) as n from sqlite_master where type = 'table'")
    .get() as { n: number };
  return { ready: true, tables: tables.n, file: join(dataFolder(), "ouaqt.db") };
});

ipcMain.handle("products:list", (_event, term?: string) =>
  typeof term === "string" && term.trim()
    ? searchProducts(open(), term)
    : listProducts(open())
);

function viaOf(proof: Proof) {
  return "serial" in proof ? ("serial" as const) : "nearby" in proof ? ("nearby" as const) : ("link" as const);
}

/*
 * Activation, from any proof. The serial the owner typed and the token the
 * link carried go down exactly the same path, so there is one activation to
 * get right and not two.
 */
async function runActivation(proof: Proof) {
  const db = open();
  const answer = await activate({
    proof,
    deviceId,
    platform: process.platform === "win32" ? "windows" : "mac",
    fingerprint: await thisMachine(),
    /* The shop this database already belongs to, if any. See LICENCE_API.md. */
    expectBusinessId: getSetting(db, "business_id") ?? undefined,
    appVersion: app.getVersion(),
  });

  if (!answer.ok) {
    return {
      ok: false as const,
      error: answer.error,
      because: answer.because,
      supportWhatsapp: answer.supportWhatsapp,
      via: viaOf(proof),
      shop: answer.shop,
    };
  }

  const applied = await applyActivation(db, dataFolder(), deviceId, answer);
  /* A website too old to send the serial back: the one he typed is the same number. */
  if (applied.ok && "serial" in proof && !getSetting(db, "serial")) setSetting(db, "serial", proof.serial.replace(/[\s-]/g, "").toUpperCase());
  if (!applied.ok) {
    return { ok: false as const, error: applied.reason, via: viaOf(proof) };
  }
  applyTradeIcon();
  return { ok: true as const, products: applied.products, staff: applied.staff };
}

/*
 * Asking the website whether anything changed: a renewal the owner paid for,
 * a suspension, or the software he described again on the site. True when
 * something the screens show is now different. Without a network, or before
 * activation, it quietly does nothing: the licence file already says what
 * holds, and for how long.
 */
function openPack(): string | null {
  const loaded = loadConfiguration(join(dataFolder(), "configuration.json"));
  return loaded.ok ? loaded.configuration.pack : null;
}

async function runRefresh(): Promise<{ reached: boolean; changed: boolean; tradeChanged: boolean }> {
  if (DEMO) return { reached: false, changed: false, tradeChanged: false };
  const db = open();
  const businessId = getSetting(db, "business_id");
  const deviceToken = readDeviceToken(dataFolder());
  if (!businessId || !deviceToken) return { reached: false, changed: false, tradeChanged: false };
  const packBefore = openPack();
  const version = Number(getSetting(db, "configuration_version"));
  const answer = await refresh({
    businessId,
    deviceId,
    deviceToken,
    ...(Number.isInteger(version) && version >= 0 ? { configurationVersion: version } : {}),
    appVersion: app.getVersion(),
  });
  if (!answer.ok) return { reached: false, changed: false, tradeChanged: false };
  const applied = await applyRefresh(db, dataFolder(), deviceId, answer);
  if (applied.ok && applied.changed) applyTradeIcon();
  const changed = applied.ok && applied.changed;
  return { reached: true, changed, tradeChanged: changed && openPack() !== packBefore };
}

/*
 * Asked by the end-of-trial window while it is open: has a payment been
 * confirmed? The same refresh as at start, then the licence read again, so
 * a confirmed payment opens the software within the minute.
 */
ipcMain.handle("licence:check", async () => {
  if (DEMO) return { reached: true, state: demoLicence(process.env.OUAQT_DEMO_LICENCE) };
  const reached = await runRefresh()
    .then((result) => result.reached)
    .catch(() => false);
  return { reached, state: await licenceState(dataFolder(), deviceId) };
});

/*
 * WhatsApp, and nothing else. The screens can ask to open one kind of link,
 * to one place, built here from digits: they cannot hand over a URL.
 */
ipcMain.handle("open:whatsapp", (_event, number: string, text?: unknown) => {
  const digits = String(number ?? "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return;
  /* A message already written, so he only has to attach the screenshot. */
  const message = typeof text === "string" && text.trim() ? `?text=${encodeURIComponent(text.slice(0, 500))}` : "";
  void shell.openExternal(`https://wa.me/${digits}${message}`);
});

/*
 * A report written as a message, with no number: WhatsApp opens on the
 * computer, or in the browser, and the owner chooses who gets it. The text is
 * the only thing the screen hands over, and it is cut to what a link carries.
 */
ipcMain.handle("open:whatsappText", (_event, text: unknown) => {
  if (typeof text !== "string" || !text.trim()) return;
  void shell.openExternal(`https://wa.me/?text=${encodeURIComponent(text.slice(0, 4000))}`); // not-a-rule: what wa.me reliably carries
});

/*
 * The payment's screenshot, sent from here with the shop's serial. Confirmed,
 * the licence is read again at once so the window sees it open.
 */
ipcMain.handle("licence:sendScreenshot", async (_event, bytes: unknown) => {
  const serial = shownSerial();
  if (!serial) return { kind: "problem", reason: "unknown_serial" };
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return { kind: "problem", reason: "bad_image" };
  const answer = await sendScreenshot(serial, bytes);
  /* A demo has no licence to refresh: a confirmed payment opens it for the picture of what follows. */
  if (answer.kind === "confirmed" && DEMO) process.env.OUAQT_DEMO_LICENCE = "active:30"; // not-a-rule: a month, for a picture
  else if (answer.kind === "confirmed") await runRefresh().catch(() => undefined);
  return answer;
});

ipcMain.handle("app:info", () => ({
  testBuild: TEST_BUILD,
  version: app.getVersion(),
  /* Which website this build activates against, so a test run can see it. */
  server: TEST_BUILD ? apiOrigin() : null,
  /* A picture of the phone's screens, taken on a computer: only ever in a demo. */
  ...(DEMO && process.env.OUAQT_DEMO_PHONE === "1" ? { phone: true } : {}),
}));

ipcMain.handle("licence:state", async () => {
  /* A demo can pretend to be near or past the end of its trial, for pictures of those screens. */
  if (DEMO) return demoLicence(process.env.OUAQT_DEMO_LICENCE);
  return licenceState(dataFolder(), deviceId);
});

/*
 * The shop made from Diwan's first screen (2026-11-30): ouaqt.com makes the
 * account and the shop and answers with its serial, which is activated here
 * as if it had been typed. An owner who already has a shop signs in with the
 * same call (create: false) and gets his own back.
 */
ipcMain.handle("licence:register", async (_event, details: ShopDetails) => {
  if (!details || typeof details.nameLatin !== "string" || typeof details.phone !== "string" || typeof details.password !== "string") {
    return { ok: false as const, error: "invalid", via: "serial" as const };
  }
  const made = await registerShop(details);
  if (!made.ok) return { ok: false as const, error: made.error, via: "serial" as const };
  const proof = { serial: made.serial };
  const result = await runActivation(proof);
  return (await openOverUnusable(proof, result)) ?? result;
});

/* The trade chosen on the website before this download, to open the first screen on it. */
ipcMain.handle("licence:downloadedTrade", () => downloadedTrade(process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : null));

ipcMain.handle("licence:activate", async (_event, serial: string) => {
  if (typeof serial !== "string" || !serial.trim()) {
    return { ok: false as const, error: "unknown_serial", via: "serial" as const };
  }
  const proof = { serial: serial.trim() };
  const result = await runActivation(proof);
  return (await openOverUnusable(proof, result)) ?? result;
});

/*
 * The first start: was this software downloaded from where it stands? When
 * the website says one shop was, it opens straight on that shop and the
 * trial starts, with nothing to type. The screens then speak the language
 * the shop was built in, unless one was already chosen on this computer.
 * Anything else, and the owner is asked for his serial as before.
 */
ipcMain.handle("licence:nearby", async () => {
  if (DEMO) return { ok: false as const, error: "no_nearby", via: "nearby" as const };
  const current = await licenceState(dataFolder(), deviceId);
  if (current.kind !== "none") return { ok: false as const, error: "already_active", via: "nearby" as const };
  const tried = await runActivation({ nearby: true });
  const result = (await openOverUnusable({ nearby: true }, tried)) ?? tried;
  if (result.ok && !getSetting(open(), "ui_language")) {
    const loaded = loadConfiguration(join(dataFolder(), "configuration.json"));
    if (loaded.ok) setSetting(open(), "ui_language", loaded.configuration.language.app);
  }
  return result;
});

ipcMain.handle("sales:recent", (_event, limit?: number) => recentSales(open(), limit));

/*
 * The screens after the till: stock, customers, the drawer, reports,
 * printing and backups. Registered once, in their own file, with the few
 * things they need from here.
 */
const screens: Context = {
  database: open,
  deviceId: () => deviceId,
  dataFolder,
  databaseFile,
  configuration: () => {
    const loaded = loadConfiguration(join(dataFolder(), "configuration.json"));
    return loaded.ok ? loaded.configuration : null;
  },
  window: () => mainWindow,
  /*
   * Read-only means read-only here, not only on the screen. Everything
   * already recorded stays visible; nothing new is written until the
   * licence says otherwise. A refusal is told to the window, so a sale
   * rung up the minute the licence ended brings up the window that says
   * why, rather than a till that quietly stops saving.
   */
  writable: async () => {
    if (DEMO) return true;
    const may = await maySell(dataFolder(), deviceId);
    if (!may) mainWindow?.webContents.send("licence:refused");
    return may;
  },
  closeDatabase: () => {
    database?.close();
    database = null;
  },
};
registerScreens(screens);
registerTrades(screens);

/*
 * The shop's devices seeing each other's work. Not in a demo, which is an
 * invented shop, and not in a walk, which must not reach a server.
 */
let devices: ReturnType<typeof startSync> | null = null;
function connectDevices() {
  if (DEMO || devices) return;
  devices = startSync({
    /* Never one that has been closed: between two shops, or while the app is leaving. */
    database: () => (database?.open ? database : null),
    deviceId: () => deviceId,
    deviceToken: () => readDeviceToken(dataFolder()),
    onChanged: () => mainWindow?.webContents.send("sync:changed"),
  });
}
ipcMain.handle("sync:status", () => devices?.status() ?? { state: "off", lastAt: null, pending: 0 });
ipcMain.handle("sync:now", () => devices?.now());

/* ── Another shop on this computer ─────────────────────────────────── */

/*
 * A shop the owner has just downloaded, or linked, or typed the serial of,
 * while this computer runs another one. Held here until he says whether to
 * open it: the proof is kept in memory only, never written anywhere.
 */
let otherShop: { proof: Proof; shop: OtherShop; via: "link" | "nearby" | "serial" } | null = null;

function describeOther() {
  if (!otherShop) return null;
  const loaded = loadConfiguration(join(dataFolder(), "configuration.json"));
  return {
    shop: otherShop.shop,
    via: otherShop.via,
    current: loaded.ok
      ? { name: loaded.configuration.business.nameLatin, nameArabic: loaded.configuration.business.nameArabic ?? null, pack: loaded.configuration.pack }
      : null,
  };
}

function offerOtherShop(proof: Proof, shop: OtherShop, via: "link" | "nearby" | "serial") {
  otherShop = { proof, shop, via };
  mainWindow?.webContents.send("shop:other", describeOther());
}

/*
 * No for a shop downloaded from this connection is remembered for a day, so
 * the question is not asked at every start while the download is fresh. A
 * link or a serial is always asked about: those were meant.
 */
const DECLINED = "declined_shop";
function declinedLately(id: string): boolean {
  const [shop, at] = (getSetting(open(), DECLINED) ?? "").split("|");
  return shop === id && Date.now() - Number(at) < 24 * 3_600_000; // not-a-rule: a day
}

/*
 * The start of an app that already has its shop: was another one downloaded
 * from where it stands, in the last hours? That is the owner who chose a
 * pharmacy on the website after trying a hotel on this computer. The same
 * shop downloaded again is simply brought up to date.
 */
let askedAt = 0;
async function askAboutDownloadedShop() {
  if (DEMO || SMOKE) return;
  /* Coming back to the window asks again, but not at every click on it. */
  if (otherShop || Date.now() - askedAt < 20_000) return; // not-a-rule: seconds between two questions to the website
  askedAt = Date.now();
  const current = await licenceState(dataFolder(), deviceId);
  if (current.kind !== "ok") return;
  const result = await runActivation({ nearby: true });
  if (result.ok) {
    mainWindow?.webContents.send("licence:activated", result);
    return;
  }
  if (result.error === "different_business" && result.shop && !declinedLately(result.shop.id)) {
    offerOtherShop({ nearby: true }, result.shop, "nearby");
  }
}

/* The computer's own choices that belong to the computer, not to a shop, carried into a new shop's folder. */
const CARRIED = ["ui_language", "ui_theme", "print_printer", "print_auto"];

/*
 * Opening another shop. Its folder is the one the computer already has for
 * it, or a new one; the shop open until now is closed, never touched, and
 * stays on the computer. When the new one cannot open (a trial refused, no
 * network), everything goes back to where it was, and only the empty folder
 * made for the attempt is removed.
 */
async function openOtherShop(proof: Proof, shop: OtherShop) {
  const base = app.getPath("userData");
  const before = dataFolder();
  const had = folderOfShop(base, shop.id, before);
  const folder = had ?? folderFor(base, shop.id);
  if (!folder) return { ok: false as const, error: "not_available", via: viaOf(proof) };
  const made = !existsSync(folder);
  const carried = CARRIED.map((key) => [key, getSetting(open(), key)] as const);

  closeShopDatabase();
  let result: Awaited<ReturnType<typeof runActivation>>;
  try {
    makeFolder(folder);
    shopFolder = folder;
    openShopDatabase();
    if (!had) for (const [key, value] of carried) if (value !== null) setSetting(open(), key, value);
    result = await runActivation(proof);
  } catch (error) {
    console.error("opening another shop failed", error);
    result = { ok: false as const, error: "not_available", via: viaOf(proof), because: undefined, supportWhatsapp: undefined, shop: undefined };
  }

  if (!result.ok) {
    closeShopDatabase();
    shopFolder = before;
    openShopDatabase();
    if (made && resolve(folder) !== resolve(before)) rmSync(folder, { recursive: true, force: true });
    return result;
  }
  rememberOpen(base, folder);
  return result;
}

/*
 * The serial screen, over a shop this computer can no longer open: its
 * licence is gone or cannot be checked (a shop from a test server, a device
 * staff released). A serial, or a download from where it stands, for
 * another shop then opens that shop at once, in a folder of its own, the way
 * the question below does over a shop that works. Nothing is asked: the shop
 * here could not be opened anyway, and it stays where it is, untouched, to
 * come back to from Settings once its licence is sorted out. Before this, the
 * screen only said "this computer holds another shop", and a tester
 * installing shop after shop on one Mac was stuck on it (2026-11-10).
 */
async function openOverUnusable(proof: Proof, result: Awaited<ReturnType<typeof runActivation>>) {
  if (result.ok || result.error !== "different_business" || !result.shop) return null;
  const current = await licenceState(dataFolder(), deviceId);
  if (current.kind !== "none") return null;
  const opened = await openOtherShop(proof, result.shop);
  if (opened.ok) mainWindow?.webContents.reload();
  return opened;
}

/* A shop this computer already holds, opened without the network: the pointer moves, nothing else. */
function openShopHere(businessId: string): boolean {
  const base = app.getPath("userData");
  const before = dataFolder();
  const folder = folderOfShop(base, businessId, before);
  if (!folder) return false;
  if (resolve(folder) === resolve(before)) return true;
  closeShopDatabase();
  try {
    shopFolder = folder;
    openShopDatabase();
  } catch (error) {
    console.error("opening a shop on this computer failed", error);
    closeShopDatabase();
    shopFolder = before;
    openShopDatabase();
    return false;
  }
  rememberOpen(base, folder);
  applyTradeIcon();
  void runRefresh().catch((error) => console.error("refresh failed", error));
  return true;
}

ipcMain.handle("shop:pending", () => describeOther());

ipcMain.handle("shop:open", async () => {
  if (!otherShop) return { ok: false as const, error: "nothing_pending", via: "link" as const };
  const { proof, shop } = otherShop;
  otherShop = null;
  const result = await openOtherShop(proof, shop);
  if (result.ok) mainWindow?.webContents.reload();
  return result;
});

ipcMain.handle("shop:stay", () => {
  if (otherShop?.via === "nearby") setSetting(open(), DECLINED, `${otherShop.shop.id}|${Date.now()}`);
  otherShop = null;
});

ipcMain.handle("shops:list", () => (DEMO ? [] : shopsOnComputer(app.getPath("userData"), dataFolder())));

ipcMain.handle("shops:switch", (_event, businessId: unknown) => {
  if (DEMO || typeof businessId !== "string") return false;
  const opened = openShopHere(businessId);
  if (opened) mainWindow?.webContents.reload();
  return opened;
});

/* A serial typed in Settings: this shop again, brought up to date, or another one, asked about first. */
ipcMain.handle("shops:serial", async (_event, serial: unknown) => {
  if (DEMO || typeof serial !== "string" || !serial.trim()) return { ok: false as const, error: "unknown_serial", via: "serial" as const };
  const result = await runActivation({ serial: serial.trim() });
  if (!result.ok && result.error === "different_business" && result.shop) {
    offerOtherShop({ serial: serial.trim() }, result.shop, "serial");
    return { ok: false as const, error: "asked", via: "serial" as const };
  }
  if (result.ok) mainWindow?.webContents.reload();
  return result;
});

/*
 * If the app cannot start, it says so. Otherwise an owner double-clicks the
 * icon and nothing happens, which is the one failure with no way forward. The
 * message is in both languages because no configuration has been read yet,
 * and it ends with the reason, for whoever he sends a photo of it to.
 */
function cannotStart(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  if (SMOKE) {
    console.error("OUAQT_SMOKE_FAIL", reason);
    app.exit(1);
    return;
  }
  dialog.showErrorBox(
    "Diwan",
    [
      "Le logiciel n'a pas pu démarrer. Écrivez-nous sur WhatsApp avec une photo de ce message.",
      "",
      "تعذر تشغيل البرنامج. راسلنا على واتساب مع صورة لهذه الرسالة.",
      "",
      `Pour l'assistance : ${reason}`,
    ].join("\n")
  );
  app.quit();
}

/*
 * The launch check the pipeline runs on every build: demo mode, its own data
 * folder, and a line on stdout once the window has loaded. A build that
 * cannot open its window never becomes a release.
 */
const SMOKE = DEMO && process.env.OUAQT_SMOKE === "1";
if (SMOKE) {
  process.on("uncaughtException", cannotStart);
  process.on("unhandledRejection", cannotStart);
}

app.whenReady().then(() => {
  if (!primary) return;
  /* Only copying to the clipboard (the serial) is asked of the system; everything else is refused. */
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "clipboard-sanitized-write"));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === "clipboard-sanitized-write");
  try {
    start();
  } catch (error) {
    cannotStart(error);
    return;
  }
  createWindow();

  /*
   * The daily copy of the database, now and every few hours while the app
   * stays open. Not in the launch check, which must leave nothing behind.
   */
  if (!SMOKE) {
    const copy = () => {
      if (database) void automaticBackup(database, dataFolder()).catch((error) => console.error("backup failed", error));
    };
    copy();
    setInterval(copy, 3 * 3_600_000); // not-a-rule: how often to look whether today's copy exists
  }

  if (SMOKE) {
    mainWindow?.webContents.once("did-finish-load", () => {
      console.log("OUAQT_SMOKE_OK");
      app.quit();
    });
  }
  watchForUpdates(() => mainWindow, DEMO);
  connectDevices();

  /*
   * What changed on the website, at start and every few hours. A change
   * found at start shows at once, before anyone has begun a ticket; one
   * found later waits for the next start rather than reloading the screen
   * under a cashier's hands.
   */
  if (!SMOKE && !DEMO) {
    const startedAt = Date.now();
    /*
     * A new trade is another software altogether: every screen on show
     * belongs to the old one, so it opens at once, whenever it arrives.
     */
    void runRefresh()
      .then(({ changed, tradeChanged }) => {
        if (tradeChanged || (changed && Date.now() - startedAt < 60_000)) mainWindow?.webContents.reload(); // not-a-rule: the first minute after opening
      })
      .catch((error) => console.error("refresh failed", error));
    setInterval(
      () =>
        void runRefresh()
          .then(({ tradeChanged }) => {
            if (tradeChanged) mainWindow?.webContents.reload();
          })
          .catch((error) => console.error("refresh failed", error)),
      3 * 3_600_000 // not-a-rule: how often to ask
    );
    /* A shop downloaded from here since this one was opened: the owner is asked, once the window can ask him. */
    mainWindow?.webContents.once("did-finish-load", () => void askAboutDownloadedShop());
  }

  /*
   * A link from step 4. If this computer already has a working licence the
   * token is simply not needed, and is not spent. Otherwise it goes down the
   * same path as a typed serial, and the screen is told how it went.
   */
  onToken((token) => {
    void (async () => {
      const current = await licenceState(dataFolder(), deviceId);
      const result = await runActivation({ token });
      /*
       * With a shop already open, the link is for it or for another one. For
       * it: its newest configuration, applied now, so the trade he just chose
       * again on the website is on screen when the window reloads. For
       * another: he is asked, and nothing changes until he answers.
       */
      if (current.kind === "ok" && !result.ok && result.error === "different_business" && result.shop) {
        offerOtherShop({ token }, result.shop, "link");
        return;
      }
      mainWindow?.webContents.send("licence:activated", result);
    })();
  });

  /*
   * Coming back to an app that is already running: its Dock icon on a Mac,
   * or the icon opened a second time on any system (the second copy hands
   * over and leaves, see protocol.ts). The window comes back to the front,
   * made again if it was closed, and the website is asked once more whether
   * another shop was downloaded here since: an owner who has just built a
   * second software opens "OUAQT" to find it, and the app was already open
   * behind his browser on the first one.
   */
  const comeBack = () => {
    /* A walk or a launch check runs on somebody's desktop: it never takes their focus. */
    if (SMOKE || process.env.OUAQT_WALK) return;
    const ask = () => void askAboutDownloadedShop().catch((error) => console.error("asking about a downloaded shop failed", error));
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      mainWindow?.webContents.once("did-finish-load", ask);
      return;
    }
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    /* A window still loading shows itself when it is ready; only one already on screen is brought forward. */
    if (!mainWindow.isVisible()) return;
    mainWindow.focus();
    ask();
  };
  app.on("activate", comeBack);
  app.on("second-instance", comeBack);
});

/* Whatever else the app ever makes, a print window included: no webview, no window of its own. */
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

/*
 * A Mac keeps the app in its Dock when the window is closed, and the window
 * comes back from there. The shop's database therefore stays open until the
 * app itself leaves. It used to be closed with the window, while the app,
 * its timers and the Dock icon lived on: the devices' exchange then read a
 * closed database and the Mac showed "A JavaScript error occurred in the
 * main process", and the window brought back from the Dock had no shop
 * behind it (2026-11-10).
 */
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  devices?.stop();
  devices = null;
  closeShopDatabase();
});
