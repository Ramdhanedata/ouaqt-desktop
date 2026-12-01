import { useEffect, useRef, useState } from "react";
import { machine, type ActivationResult, type UiLanguage } from "./bridge";
import { copyFor, tradeName } from "./i18n";

/*
 * The shop made from Diwan itself, on first start (2026-11-30).
 *
 * The website now asks only the trade and offers its download. Here the
 * owner gives what the website used to ask: the trade (already chosen when
 * the website could tell, see licence:downloadedTrade), the shop's name in
 * Latin and Arabic letters, its address, his phone and a password, and a
 * logo if he has one. ouaqt.com makes the account and the shop; the app is
 * activated with the shop's serial and opens on it, and the trial starts.
 *
 * An owner who already has a shop chooses "J'ai déjà un compte", gives his
 * phone and password, and his own shop opens.
 */

const TRADES = ["pharmacy", "shop", "restaurant", "bakery", "warehouse", "hotel", "transport", "wash", "general"] as const;

const WORDS = {
  fr: {
    title: "Créez votre boutique",
    lead: "Remplissez ce que vous voulez : rien n'est obligatoire. Ce que vous écrivez apparaît sur vos reçus.",
    trade: "Votre activité",
    changeTrade: "changer",
    name: "Nom du commerce",
    nameArabic: "Nom en arabe",
    address: "Adresse",
    phone: "Votre téléphone",
    phoneHint: "Avec un mot de passe, il vous permet de retrouver votre boutique sur un autre ordinateur. Il s'imprime aussi sur vos reçus.",
    password: "Mot de passe",
    passwordPlain: "Mot de passe",
    passwordHint: "À vous de choisir : 4 chiffres, 8, ou ce que vous voulez.",
    logo: "Logo",
    logoPick: "Choisir une image",
    logoChange: "Changer l'image",
    logoRemove: "Retirer",
    create: "Créer ma boutique et commencer l'essai",
    working: "Création de votre boutique…",
    haveAccount: "J'ai déjà un compte",
    newAccount: "Créer une nouvelle boutique",
    signIn: "Ouvrir ma boutique",
    signInLead: "Le téléphone et le mot de passe de votre compte OUAQT.",
    errors: {
      account_exists: "Ce numéro a déjà un compte avec un autre mot de passe. Choisissez « J'ai déjà un compte ».",
      wrong_password: "Numéro ou mot de passe incorrect.",
      no_shop: "Ce compte n'a pas encore de boutique. Choisissez « Créer une nouvelle boutique ».",
      other_product: "Ce compte est un compte Mizan. Créez une boutique avec un autre numéro, ou ouvrez Mizan.",
      password_short: "Ce mot de passe est trop court.",
      invalid: "Écrivez le numéro et le mot de passe de votre compte.",
      no_network: "Pas de connexion internet. La création de la boutique en a besoin une seule fois.",
      service_unavailable: "Le service OUAQT ne répond pas. Réessayez dans un moment.",
      slow_down: "Trop d'essais. Attendez quelques minutes.",
      bad_logo: "Cette image ne se lit pas. Essayez un fichier PNG ou JPEG.",
    },
  },
  ar: {
    title: "أنشئ محلّك",
    lead: "املأ ما تريد، لا شيء إلزامي. ما تكتبه يظهر على وصولاتك.",
    trade: "نشاطك",
    changeTrade: "تغيير",
    name: "اسم المحل",
    nameArabic: "الاسم بالعربية",
    address: "العنوان",
    phone: "رقم هاتفك",
    phoneHint: "مع كلمة مرور، يسمح لك باسترجاع محلّك على حاسوب آخر. ويُطبع أيضًا على وصولاتك.",
    password: "كلمة المرور",
    passwordPlain: "كلمة المرور",
    passwordHint: "اختر ما تريد: 4 أرقام، أو 8، أو أي كلمة تناسبك.",
    logo: "الشعار",
    logoPick: "اختر صورة",
    logoChange: "غيّر الصورة",
    logoRemove: "احذف",
    create: "أنشئ محلّي وابدأ التجريب",
    working: "جارٍ إنشاء محلّك…",
    haveAccount: "لدي حساب",
    newAccount: "إنشاء محل جديد",
    signIn: "افتح محلّي",
    signInLead: "رقم الهاتف وكلمة المرور لحسابك في OUAQT.",
    errors: {
      account_exists: "لهذا الرقم حساب بكلمة مرور أخرى. اختر «لدي حساب».",
      wrong_password: "الرقم أو كلمة المرور غير صحيحة.",
      no_shop: "هذا الحساب ليس له محل بعد. اختر «إنشاء محل جديد».",
      other_product: "هذا حساب ميزان. أنشئ محلا برقم آخر أو افتح ميزان.",
      password_short: "كلمة المرور هذه قصيرة جدًا.",
      invalid: "اكتب رقم حسابك وكلمة المرور.",
      no_network: "لا يوجد اتصال بالإنترنت. يحتاجه إنشاء المحل مرة واحدة فقط.",
      service_unavailable: "خدمة OUAQT لا تستجيب. أعد المحاولة بعد قليل.",
      slow_down: "محاولات كثيرة. انتظر بضع دقائق.",
      bad_logo: "تعذرت قراءة هذه الصورة. جرّب ملف PNG أو JPEG.",
    },
  },
  en: {
    title: "Create your shop",
    lead: "Fill in what you like: nothing is required. What you write appears on your receipts.",
    trade: "Your trade",
    changeTrade: "change",
    name: "Business name",
    nameArabic: "Name in Arabic",
    address: "Address",
    phone: "Your phone",
    phoneHint: "With a password, it lets you find your shop again on another computer. It's also printed on your receipts.",
    password: "Password",
    passwordPlain: "Password",
    passwordHint: "Your choice: 4 digits, 8, or anything you like.",
    logo: "Logo",
    logoPick: "Choose a picture",
    logoChange: "Change the picture",
    logoRemove: "Remove",
    create: "Create my shop and start the trial",
    working: "Creating your shop…",
    haveAccount: "I already have an account",
    newAccount: "Create a new shop",
    signIn: "Open my shop",
    signInLead: "The phone and password of your OUAQT account.",
    errors: {
      account_exists: "This number already has an account with another password. Choose “I already have an account”.",
      wrong_password: "Wrong number or password.",
      no_shop: "This account has no shop yet. Choose “Create a new shop”.",
      other_product: "This is a Mizan account. Create a shop with another number, or open Mizan.",
      password_short: "This password is too short.",
      invalid: "Type your account's number and password.",
      no_network: "No internet connection. Creating the shop needs it just once.",
      service_unavailable: "The OUAQT service isn't answering. Try again in a moment.",
      slow_down: "Too many tries. Wait a few minutes.",
      bad_logo: "That picture can't be read. Try a PNG or JPEG file.",
    },
  },
} as const;

type Logo = { colour: string; mono: string };

const LONGEST = 512; // not-a-rule: pixels on the long side, plenty for a receipt
const MOST_BYTES = 900_000; // not-a-rule: under the website's 1 MB per picture

/*
 * The logo in colour for the screen, and in black on white for the receipt
 * printer, drawn here so nothing but two small PNGs leaves the computer.
 */
async function logoOf(file: File): Promise<Logo | null> {
  try {
    const picture = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const pen = canvas.getContext("2d");
    if (!pen) return null;
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const colour = canvas.toDataURL("image/png");
    const pixels = pen.getImageData(0, 0, canvas.width, canvas.height);
    for (let at = 0; at < pixels.data.length; at += 4) {
      const light = 0.299 * pixels.data[at] + 0.587 * pixels.data[at + 1] + 0.114 * pixels.data[at + 2];
      const ink = light < 160 ? 0 : 255; // not-a-rule: where grey turns to black on a thermal printer
      pixels.data[at] = pixels.data[at + 1] = pixels.data[at + 2] = ink;
      pixels.data[at + 3] = 255;
    }
    pen.putImageData(pixels, 0, 0);
    const mono = canvas.toDataURL("image/png");
    return colour.length * 0.75 < MOST_BYTES && mono.length * 0.75 < MOST_BYTES ? { colour, mono } : null;
  } catch {
    return null;
  }
}

export function CreateShop({ language, onDone, onProblem }: { language: UiLanguage; onDone: () => void; onProblem: (result: Extract<ActivationResult, { ok: false }> | null) => void }) {
  const w = WORDS[language];
  const copy = copyFor(language);
  const rtl = language === "ar";
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [pack, setPack] = useState<string>("shop");
  /*
   * "asking" until the website answers, then "known" when the trade was
   * chosen there (the list is not shown again), or "choose" when it could not
   * tell, or when the owner wants another trade.
   */
  const [trade, setTrade] = useState<"asking" | "known" | "choose">("asking");
  const [name, setName] = useState("");
  const [nameArabic, setNameArabic] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [logo, setLogo] = useState<Logo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  /* The trade chosen on the website, when it can tell. */
  useEffect(() => {
    void machine.downloadedTrade().then(
      (chosen) => {
        if (chosen && (TRADES as readonly string[]).includes(chosen)) {
          setPack(chosen);
          setTrade("known");
        } else setTrade("choose");
      },
      () => setTrade("choose")
    );
  }, []);

  /*
   * Nothing is required to make a shop (2026-12-01, Adel's decision): the
   * button is always there, and the website fills what was left empty. Only
   * signing in to a shop he already has needs his number and password, and
   * then the screen says so rather than greying the button.
   */
  const ready = !(mode === "new" && trade === "asking");

  async function submit() {
    if (!ready || working) return;
    if (mode === "existing" && (phone.replace(/\D/g, "") === "" || password === "")) {
      setError(w.errors.invalid);
      return;
    }
    setWorking(true);
    setError(null);
    onProblem(null);
    const result = await machine.registerShop({
      pack,
      language,
      nameLatin: mode === "existing" ? name.trim() || "-" : name.trim(),
      nameArabic: nameArabic || undefined,
      address: address || undefined,
      phone,
      password,
      create: mode === "new",
      logo: logo ?? undefined,
    });
    setWorking(false);
    if (result.ok) return onDone();
    const known = (w.errors as Record<string, string>)[result.error];
    if (known) setError(known);
    /* A refusal of the activation itself (a trial refused, too many devices) is told by the activation screen. */
    else onProblem(result);
  }

  const input = "min-h-[52px] w-full rounded-lg border-2 border-line-strong bg-surface px-4 text-lg outline-none focus:border-ink";
  const label = "mb-1.5 block text-base font-medium text-ink-2";

  return (
    <form
      dir={rtl ? "rtl" : "ltr"}
      className="mt-6 flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex rounded-lg bg-hover p-1">
        {(["new", "existing"] as const).map((one) => (
          <button
            key={one}
            type="button"
            onClick={() => (setMode(one), setError(null))}
            className={`min-h-[44px] flex-1 rounded-md text-base font-medium ${mode === one ? "bg-surface text-ink shadow-sm" : "text-ink-3"}`}
          >
            {one === "new" ? w.newAccount : w.haveAccount}
          </button>
        ))}
      </div>

      {mode === "new" ? (
        <>
          <p className="text-base leading-relaxed text-ink-2">{w.lead}</p>
          {trade === "choose" ? (
            <label>
              <span className={label}>{w.trade}</span>
              <select value={pack} onChange={(event) => setPack(event.target.value)} className={input}>
                {TRADES.map((one) => (
                  <option key={one} value={one}>
                    {tradeName(one, copy)}
                  </option>
                ))}
              </select>
            </label>
          ) : trade === "known" ? (
            /* Chosen on the website: said once, quietly, with a way to change it. */
            <p className="text-sm text-ink-3">
              {tradeName(pack, copy)} ·{" "}
              <button type="button" onClick={() => setTrade("choose")} className="underline underline-offset-2 hover:text-ink">
                {w.changeTrade}
              </button>
            </p>
          ) : null}
          <label>
            <span className={label}>{w.name}</span>
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={60} className={input} />
          </label>
          <label>
            <span className={label}>{w.nameArabic}</span>
            <input dir="rtl" value={nameArabic} onChange={(event) => setNameArabic(event.target.value)} maxLength={60} className={input} />
          </label>
          <label>
            <span className={label}>{w.address}</span>
            <input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={120} className={input} />
          </label>
        </>
      ) : (
        <p className="text-base leading-relaxed text-ink-2">{w.signInLead}</p>
      )}

      <label>
        <span className={label}>{w.phone}</span>
        <input dir="ltr" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="38 08 72 72" autoComplete="username" className={input} />
        {mode === "new" ? <span className="mt-1 block text-sm text-ink-3">{w.phoneHint}</span> : null}
      </label>
      <label>
        <span className={label}>{mode === "new" ? w.password : w.passwordPlain}</span>
        <input dir="ltr" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "new" ? "new-password" : "current-password"} className={input} />
        {mode === "new" ? <span className="mt-1 block text-sm text-ink-3">{w.passwordHint}</span> : null}
      </label>

      {mode === "new" ? (
        <div>
          <span className={label}>{w.logo}</span>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={async (event) => {
              const picked = event.target.files?.[0];
              event.target.value = "";
              if (!picked) return;
              const made = await logoOf(picked);
              if (made) setLogo(made);
              else setError(w.errors.bad_logo);
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            {logo ? <img src={logo.colour} alt="" className="h-16 w-16 rounded-lg border border-line object-contain" /> : null}
            <button type="button" onClick={() => file.current?.click()} className="min-h-[48px] rounded-full border-2 border-line-strong px-5 text-base hover:bg-hover">
              {logo ? w.logoChange : w.logoPick}
            </button>
            {logo ? (
              <button type="button" onClick={() => setLogo(null)} className="min-h-[48px] rounded-full border-2 border-line-strong px-5 text-base hover:bg-hover">
                {w.logoRemove}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="rounded-lg border-2 border-ink p-3 text-base" role="alert">
          {error}
        </p>
      ) : null}

      <button type="submit" disabled={!ready || working} className="min-h-[56px] w-full rounded-lg bg-main text-lg font-semibold text-main-foreground disabled:opacity-30">
        {working ? w.working : mode === "new" ? w.create : w.signIn}
      </button>
    </form>
  );
}

export const createShopTitle = (language: UiLanguage) => WORDS[language].title;
