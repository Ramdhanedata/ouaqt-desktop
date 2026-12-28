import { useCallback, useEffect, useMemo, useState } from "react";
import type { Configuration } from "@app-ui/index";
import { messageFor } from "./activation";
import { OtherShopQuestion } from "./other-shop";
import {
  machine,
  type ActivationResult,
  type AppInfo,
  type ConfigurationResult,
  type LicenceState,
  type OtherShopOffer,
  type Preferences,
} from "./bridge";
import { LanguageChoice } from "./language";
import { LicenceEnded, LicenceReminder, SubscribeAsk, remindsToRenew } from "./trial";
import { LockedContext, answerSubscribeAsks } from "./locked";
import { copyFor, type Copy } from "./i18n";
import { screensFor } from "./i18n/screens";
import { Cash } from "./screens/cash";
import { Customers } from "./screens/customers";
import { Reports } from "./screens/reports";
import { Sell } from "./screens/sell";
import { Settings } from "./screens/settings";
import { Stock } from "./screens/stock";
import { BakeryDay, Preorders } from "./screens/bakery";
import { Expenses } from "./screens/general";
import { Rooms, Stays } from "./screens/hotel";
import { Counter } from "./screens/counter";
import { Network, Parcels, Trips } from "./screens/transport";
import { Moves, Places } from "./screens/warehouse";
import { Washes } from "./screens/wash";
import { tradesFor } from "./i18n/trades";
import { Shell, sectionsFor, type Section } from "./shell";

/*
 * The app, arranged around one shop's configuration.
 *
 * Nothing here knows which trade it is serving. The configuration decides the
 * language and the direction, which sections exist down the side, and what
 * the till is called. Two pharmacies run this same window with different
 * answers behind them, and so does a bakery.
 */

/* What the first-run screen waits through without a word: nothing found yet, no network, or several shops on a shared connection (the screen already says to open the link). */
const QUIET = ["no_nearby", "no_network", "already_active", "nearby_ambiguous", "slow_down"];

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [licence, setLicence] = useState<LicenceState | null>(null);
  const [linkFailure, setLinkFailure] = useState<Extract<ActivationResult, { ok: false }> | null>(null);
  const [result, setResult] = useState<ConfigurationResult | null>(null);
  const [section, setSection] = useState<Section>("sale");
  /* Bumped when the builder's preview swaps the shop underneath (web/main.ts), so no screen keeps the old one's figures. */
  const [generation, setGeneration] = useState(0);
  const [note, setNote] = useState<{ text: string; kind: "done" | "failed" | "info" } | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  /* The screen that says the licence ended: shown when it ends or the app opens, and again at each refused sale. */
  const [endedSeen, setEndedSeen] = useState(false);
  /*
   * The first start asks the website whether this software was downloaded
   * from where it stands, before anything else is shown: when it was, the
   * owner's own shop opens with nothing to type. Asked once per opening.
   */
  const [nearby, setNearby] = useState<"idle" | "asking" | "done">("idle");
  /*
   * No shop found here: the computer makes its own on first start, with
   * nothing typed (2026-12-28). Only a failure shows the sign-in screen.
   */
  const [madeShop, setMadeShop] = useState<"idle" | "making" | "made" | "failed">("idle");
  /* Another shop than the open one, waiting for the owner's answer. */
  const [otherShop, setOtherShop] = useState<OtherShopOffer | null>(null);
  useEffect(() => {
    void machine.pendingShop().then((offer) => offer && setOtherShop(offer));
    return machine.onOtherShop(setOtherShop);
  }, []);
  const choose = useCallback((next: Partial<Preferences>) => {
    void machine.writePreferences(next as Parameters<typeof machine.writePreferences>[0]).then(setPrefs);
  }, []);

  /*
   * A sale that went through says so and then gets out of the way. One that
   * did not stays until somebody reads it.
   */
  useEffect(() => {
    if (note?.kind !== "done") return;
    const timer = setTimeout(() => setNote(null), 4000); // not-a-rule: how long a confirmation lingers
    return () => clearTimeout(timer);
  }, [note]);


  /* Everything the window shows follows from the licence, so it is read first. */
  const reload = useCallback(() => {
    void machine.licenceState().then(setLicence);
    void machine.readConfiguration().then(setResult);
  }, []);

  /*
   * A trial or a licence ends at a moment, not at an opening. It is read
   * again every minute and whenever the window comes back to the front, so
   * one that runs out with the app open puts up its window then, not at the
   * next start. Only a change is kept, so the screens are not redrawn for
   * nothing.
   */
  const recheck = useCallback(() => {
    void machine.licenceState().then((next) =>
      setLicence((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
    );
  }, []);

  useEffect(() => {
    const timer = setInterval(recheck, 60_000); // not-a-rule: how soon an ending shows on an open window
    window.addEventListener("focus", recheck);
    /*
     * A sale refused because the licence ended: the window that says why,
     * at once, even for an owner who had closed it to read his data.
     */
    const off = machine.onRefused(() => {
      setEndedSeen(false);
      recheck();
    });
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", recheck);
      off();
    };
  }, [recheck]);

  useEffect(() => {
    void machine.appInfo().then(setInfo);
    void machine.readPreferences().then(setPrefs);
    reload();
    /*
     * The link from step 4 activates in the main process and reports here.
     * Success reloads the shop; any failure lands on the serial screen with
     * its sentence, so a link that did not work is never a dead end.
     */
    return machine.onActivated((answer) => {
      if (answer.ok) {
        setLinkFailure(null);
        /* Its newest configuration may be another trade: every screen starts again on it. */
        setGeneration((current) => current + 1);
        reload();
      } else {
        setLinkFailure(answer);
        /* With a shop open, the serial screen is not there to say it: the note does. */
        void machine.readPreferences().then((current) =>
          setNote({ text: messageFor(answer, copyFor(current.language ?? "fr")), kind: "failed" })
        );
        reload();
      }
    });
  }, [reload]);

  /*
   * The language chosen on this computer speaks for every screen, whatever
   * the shop's configuration says: the same shop can have a cashier who reads
   * Arabic and an owner who reads French.
   */
  const configuration = useMemo(
    () =>
      result?.ok
        ? { ...result.configuration, language: { ...result.configuration.language, app: prefs?.language ?? result.configuration.language.app } }
        : null,
    [result, prefs]
  );
  const language = configuration?.language.app ?? prefs?.language ?? "fr";
  const copy = copyFor(language);

  /* Light or dark, on the whole document, so every token follows. */
  useEffect(() => {
    document.documentElement.dataset.theme = prefs?.theme ?? "light";
  }, [prefs]);

  /* An update waits for the app to close; the note stays until it is read. */
  useEffect(
    () => machine.onUpdateReady(() => setNote({ text: copyFor(language).updateReady, kind: "info" })),
    [language]
  );

  /*
   * Each trade opens on its own first section: a restaurant on its room, a
   * hotel on its rooms. A section the configuration no longer has is left.
   */
  useEffect(() => {
    if (!configuration) return;
    const available = sectionsFor(configuration);
    if (!available.includes(section)) setSection(available[0]);
  }, [configuration, section]);

  /*
   * A dialog deep in a screen can ask for another section: the payment one
   * sends to Settings, an empty till to the stock. It names the ones it would
   * take, in order, and the first this shop has is opened.
   */
  useEffect(() => {
    const go = (event: Event) => {
      const wanted = ([] as Section[]).concat((event as CustomEvent<Section | Section[]>).detail);
      const available = configuration ? sectionsFor(configuration) : [];
      const next = wanted.find((one) => available.includes(one));
      if (next) setSection(next);
    };
    window.addEventListener("ouaqt:section", go);
    return () => window.removeEventListener("ouaqt:section", go);
  }, [configuration]);

  /*
   * The builder's preview runs this app in a web page and reshapes it while
   * the owner answers (web/main.ts): each new answer asks the window to read
   * its configuration and its language again. The desktop app never sends it.
   */
  /* Another of the shop's devices' work has arrived: every screen on view reads again. */
  useEffect(() => machine.onDataChanged(() => window.dispatchEvent(new Event("ouaqt:data"))), []);

  useEffect(() => {
    const again = (event: Event) => {
      /* A new trade is a new shop underneath: every screen starts again on it. */
      if ((event as CustomEvent<{ fresh?: boolean }>).detail?.fresh) setGeneration((current) => current + 1);
      reload();
      void machine.readPreferences().then(setPrefs);
    };
    window.addEventListener("ouaqt:reload", again);
    return () => window.removeEventListener("ouaqt:reload", again);
  }, [reload]);

  useEffect(() => {
    if (licence?.kind !== "none" || nearby !== "idle") return;
    setNearby("asking");
    void machine.activateNearby().then((answer) => {
      if (answer.ok) {
        void machine.readPreferences().then(setPrefs);
        reload();
      } else if (!QUIET.includes(answer.error)) {
        /*
         * Anything but "nothing yet" is said on the screen, with its code:
         * a refusal, a link that leads nowhere, the website failing. Only
         * "nothing found" and "no network" wait quietly (2026-11-17: an
         * iPhone sat on "waiting" with its real reason never shown).
         */
        setLinkFailure(answer);
      }
      setNearby("done");
    });
  }, [licence, nearby, reload]);

  /*
   * Nothing to open and the language chosen: the shop is made here, with the
   * trade the website offered (or general), and the trial starts as before.
   * The website fills whatever is left empty, as it always has.
   */
  useEffect(() => {
    if (licence?.kind !== "none" || nearby !== "done" || linkFailure || madeShop !== "idle" || !prefs?.language) return;
    setMadeShop("making");
    void machine.downloadedTrade().then(async (trade) => {
      const made = await machine.registerShop({
        pack: trade ?? "general",
        language: prefs.language ?? "fr",
        nameLatin: "",
        phone: "",
        password: "",
        create: true,
      });
      if (made.ok) {
        setMadeShop("made");
        void machine.readPreferences().then(setPrefs);
        reload();
      } else {
        setMadeShop("failed");
        setLinkFailure(made);
      }
    });
  }, [licence, nearby, linkFailure, madeShop, prefs, reload]);

  /* The whole document turns, not only the screen: rule 13. */
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  }, [language]);

  /*
   * The ended window, once up, stays up until it lets go. A payment it sees
   * confirmed is said there, with how long it bought (a month to a year),
   * before the shop comes back, whichever check of the licence noticed it first.
   */
  const endedNow = licence?.kind === "ok" && (licence.status === "expired_trial" || licence.status === "expired");
  const [holdEnded, setHoldEnded] = useState(false);
  /* A press the ended licence refuses: the short window asking him to subscribe. */
  const [asking, setAsking] = useState(false);
  useEffect(() => answerSubscribeAsks(() => endedNow && setAsking(true)), [endedNow]);
  useEffect(() => {
    if (!endedNow) setAsking(false);
  }, [endedNow]);
  useEffect(() => {
    if (licence?.kind !== "ok") setHoldEnded(false);
    else if (endedNow && !endedSeen) setHoldEnded(true);
  }, [licence, endedNow, endedSeen]);

  if (!licence || !result || !prefs) return <Starting label={copy.starting} />;

  const test = info?.testBuild ? <TestBar copy={copy} server={info.server} /> : null;

  /* Finding the shop this software was downloaded for: a moment, before any question. */
  if (licence.kind === "none" && nearby !== "done") return <Starting label={copy.opening} />;

  /* The very first launch: the language, before anything else. */
  if (prefs.language === null) {
    return (
      <Frame top={test}>
        <LanguageChoice onChoose={(chosen) => choose({ language: chosen })} />
      </Frame>
    );
  }

  /* No licence on this machine: the screen that waits for his shop, and nothing else. */
  if (licence.kind === "none") {
    /* The shop is being made here, with nothing to type: a moment, not a screen to fill in. */
    if (madeShop !== "failed" && !linkFailure) return <Starting label={copy.opening} />;
    /* No account form, ever: a plain sentence and one button to try again. */
    const problem = linkFailure ? messageFor(linkFailure, copy) : copy.errorGeneric;
    return (
      <Frame top={test}>
        <div className="flex h-full items-center justify-center bg-background p-8 text-ink">
          <div className="w-full max-w-md text-center">
            <p className="text-lg leading-relaxed">{problem}</p>
            <button
              type="button"
              onClick={() => {
                setLinkFailure(null);
                setMadeShop("idle");
              }}
              className="mt-6 min-h-[52px] w-full rounded-lg bg-main text-lg font-semibold text-main-foreground"
            >
              {copy.activateRetry}
            </button>
          </div>
        </div>
      </Frame>
    );
  }

  if (!result.ok || !configuration) {
    const missing = !result.ok && result.reason === "missing";
    return (
      <Message
        title={missing ? copy.noConfiguration : copy.badConfiguration}
        body={missing ? copy.noConfigurationBody : copy.badConfigurationBody}
      />
    );
  }

  const notice = licence.kind === "ok" ? noticeFor(licence, copy) : null;
  const t = screensFor(language);
  const readOnly = licence.kind === "ok" && !licence.canSell;

  /* Asked over whatever is on screen, the end of a trial included: that owner may be the one who chose another trade. */
  const question = otherShop ? <OtherShopQuestion offer={otherShop} language={language} onDone={() => setOtherShop(null)} /> : null;

  if (licence.kind === "ok" && ((endedNow && !endedSeen) || holdEnded)) {
    return (
      <Frame top={test}>
        <LicenceEnded
          copy={copy}
          language={language}
          licence={licence}
          phone={info?.phone === true}
          onSeeData={() => {
            setEndedSeen(true);
            setHoldEnded(false);
          }}
          onPaid={() => {
            setHoldEnded(false);
            reload();
          }}
        />
        {question}
      </Frame>
    );
  }
  /* The trial counts down out of sight; a paid year is reminded of at its end. */
  const reminder =
    licence.kind === "ok" && remindsToRenew(licence) ? <LicenceReminder copy={copy} language={language} licence={licence} /> : null;

  /*
   * The end-of-trial summary, in the last days of the trial: what he has
   * recorded, from his own database, on his own screen. Nothing of it is
   * sent anywhere.
   */
  const trialEnding =
    licence.kind === "ok" &&
    licence.status === "trial" &&
    licence.daysLeft !== null &&
    licence.daysLeft <= licence.trialSummaryDays;

  const configurationNow = configuration;
  const tt = tradesFor(language);
  const pack = configurationNow.pack;
  const props = { configuration: configurationNow, t, readOnly };
  const tprops = { ...props, tt };
  /* What the sale screen shows beside the search: tiles for a shop that picks by eye. */
  const tiles =
    pack === "bakery" || pack === "general" || (pack === "shop" && configurationNow.features.shop?.tiles !== false) || pack === "warehouse";

  const screen = (() => {
    switch (section) {
      case "sale":
        return <Sell {...props} tiles={tiles} />;
      case "counter":
        return <Counter {...tprops} />;
      case "menu":
        return (
          <Stock
            {...props}
            catalog={{
              mode: "menu",
              title: pack === "general" ? tt.navMenu : tt.menuTitle,
              newLabel: tt.newDish,
              trackLabel: pack === "general" ? tt.trackStock : undefined,
            }}
          />
        );
      case "extras":
        return <Stock {...props} catalog={{ mode: "menu", title: tt.extrasTitle, newLabel: tt.newExtra }} />;
      case "production":
        return <BakeryDay {...tprops} />;
      case "preorders":
        return <Preorders {...tprops} />;
      case "moves":
        return <Moves {...tprops} />;
      case "rooms":
        return <Rooms {...tprops} />;
      case "stays":
        return <Stays {...tprops} />;
      case "trips":
        return <Trips {...tprops} />;
      case "parcels":
        return <Parcels {...tprops} />;
      case "network":
        return <Network {...tprops} />;
      case "washes":
        return <Washes {...tprops} />;
      case "services":
        return <Stock {...props} catalog={{ mode: "menu", title: tt.servicesTitle, newLabel: tt.newService }} />;
      case "expenses":
        return <Expenses {...tprops} />;
      case "stock":
        return (
          <Stock
            {...props}
            catalog={{
              mode: "stock",
              /* Where services are sold beside products, each product says whether it is counted. */
              trackLabel: pack === "general" || pack === "bakery" || pack === "shop" ? tt.trackStock : undefined,
            }}
          />
        );
      case "customers":
        return <Customers {...props} />;
      case "cash":
        return <Cash {...tprops} />;
      case "reports":
        return <Reports {...tprops} showTrialSummary={trialEnding} />;
      case "settings":
        return (
          <Settings
            configuration={configurationNow}
            t={t}
            info={info}
            licence={licence}
            prefs={prefs}
            onPrefs={choose}
            extra={pack === "warehouse" ? <Places t={t} tt={tt} readOnly={readOnly} /> : null}
          />
        );
      default:
        return <Message title={copy.notBuilt} body={copy.notBuiltBody} />;
    }
  })();

  return (
    <Frame top={<>{test}{notice}{reminder}</>}>
    <LockedContext.Provider value={readOnly}>
    <Shell
      key={generation}
      configuration={configurationNow}
      copy={copy}
      section={section}
      onSection={setSection}
      note={note}
      onDismissNote={() => setNote(null)}
    >
      {screen}
    </Shell>
    </LockedContext.Provider>
    {asking && licence.kind === "ok" ? (
      <SubscribeAsk
        copy={copy}
        language={language}
        licence={licence}
        onLater={() => setAsking(false)}
        onSubscribe={() => {
          setAsking(false);
          setHoldEnded(true);
        }}
      />
    ) : null}
    {question}
    </Frame>
  );
}

/* The window's own layout: whatever bars apply, then the screen under them. */
function Frame({ top, children }: { top: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex h-screen flex-col bg-background">
      {top}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

/*
 * A test build says so, on every screen, in a bar nothing can hide. It also
 * says which website it activates against, because a test pointed at the
 * wrong one is the first thing to rule out.
 */
function TestBar({ copy, server }: { copy: Copy; server: string | null }) {
  return (
    <div className="flex min-h-[40px] shrink-0 items-center justify-between gap-4 bg-ink px-4 text-base text-on-ink">
      <span className="font-semibold">{copy.testBanner}</span>
      {server ? <bdi dir="ltr" className="text-on-ink/70">{server}</bdi> : null}
    </div>
  );
}

/*
 * What the licence means for today, when it means anything. Read-only is
 * said plainly and in full; everything recorded stays on screen under it.
 */
function noticeFor(licence: Extract<LicenceState, { kind: "ok" }>, copy: Copy) {
  const bar = (text: string, strong: boolean) => (
    <div
      role="status"
      className={
        strong
          ? "shrink-0 border-b-2 border-danger bg-danger-soft px-4 py-3 text-base font-semibold leading-snug text-ink"
          : "shrink-0 border-b border-line bg-background px-4 py-2 text-base text-ink-2"
      }
    >
      {text}
    </div>
  );

  if (licence.clockWrong) return bar(copy.clockWrong, true);
  if (licence.status === "suspended") return bar(copy.readOnlySuspended, true);
  if (licence.status === "expired_trial") return bar(copy.readOnlyTrial, true);
  if (licence.status === "expired") return bar(copy.readOnlyExpired, true);
  return null;
}

function Starting({ label }: { label: string }) {
  return (
    <div className="flex h-screen items-center justify-center bg-background">
      <p className="text-lg text-ink-3">{label}</p>
    </div>
  );
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full items-center justify-center bg-background p-8">
      <div className="max-w-md">
        <h2 className="text-2xl font-semibold text-ink">{title}</h2>
        <p className="mt-3 text-lg leading-relaxed text-ink-2">{body}</p>
      </div>
    </div>
  );
}

export type { Configuration };
