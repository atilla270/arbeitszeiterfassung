// ==========================================
// 01. SUPABASE VERBINDUNG
// ==========================================

import { createClient } from
    "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm";

import {
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY
} from "./config.js";

const appUrl = new URL("./", import.meta.url);
const callbackUrl = new URL(window.location.href);
const callbackParams = new URLSearchParams(callbackUrl.hash.slice(1));

const inviteRoute = callbackUrl.searchParams.get("invite") === "1" ||
    callbackParams.get("type") === "invite";
const recoveryRoute = !inviteRoute && (
    callbackUrl.searchParams.get("recovery") === "1" ||
    callbackParams.get("type") === "recovery" ||
    ["otp_expired", "access_denied"].includes(callbackParams.get("error_code"))
);
const authLinkRoute = inviteRoute || recoveryRoute;

let inviteTokenHash = inviteRoute &&
    !callbackParams.has("error") && !callbackParams.has("error_code")
    ? callbackParams.get("token_hash") : null;
let recoveryCredentials = null;

if (authLinkRoute) {
    if (recoveryRoute && callbackParams.get("type") === "recovery" &&
        !callbackParams.has("error") && !callbackParams.has("error_code") &&
        callbackParams.get("access_token") && callbackParams.get("refresh_token")) {
        recoveryCredentials = {
            access_token: callbackParams.get("access_token"),
            refresh_token: callbackParams.get("refresh_token")
        };
    }
    const cleanUrl = new URL(appUrl);
    cleanUrl.searchParams.set(inviteRoute ? "invite" : "recovery", "1");
    history.replaceState(null, "", cleanUrl);
    callbackUrl.hash = "";
    callbackUrl.search = "";
    for (const key of [...callbackParams.keys()]) callbackParams.delete(key);
}

const supabase = createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    authLinkRoute ? {
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
            storageKey: inviteRoute ? "arbeitszeit-invite" : "arbeitszeit-recovery"
        }
    } : { auth: { flowType: "implicit" } }
);

// ==========================================
// 02. GLOBALE VARIABLEN
// ==========================================

const $ = id => document.getElementById(id);

const defaults = {
    hourly_rate: 0,
    currency: "EUR",
    work_days: [5, 6],
    default_break_minutes: 0,
    theme: "system",
    glass_style: "solid",
    glass_intensity: 50,
    accent_color: "#007aff",
    first_name: "",
    last_name: "",
    avatar_path: null
};

let currentUser = null;

let settings = { ...defaults };
let entries = [];
let payments = [];
let trashEntries = [];
let trashLoaded = false;
let pendingTrash = null;
let dashboardMonth = new Date();
let calendarMonth = new Date();
let statisticsYear = new Date().getFullYear();

let selectedDay = null;
let settingsDirty = false;
let themeDirty = false;
let pendingTheme = null;
let settingsRealtimeChannel = null;
let settingsRealtimeTimer = null;
let busy = false;
let refreshPromise = null;
let pendingGlassStyle = null;
let pendingGlassIntensity = null;
let accentDraft = null;
let pendingAccent = null;
let profileDirty = false;
let accountEpoch = 0;
let loginBusy = false;
let passkeyBusy = false;
let passwordBusy = false;
let avatarObjectUrl = null;
let avatarLoadedPath = null;
let avatarRequest = null;
let avatarBusy = false;
let avatarSelection = null;
let passkeyListRequest = null;
let entryFormBaseline = null;
let authRevision = 0;
let normalSession = null;
let normalAuthChecking = false;
let normalAuthBlocked = false;
let mfaChallenge = null;
let mfaCodeBusy = false;
let mfaManageBusy = false;
let mfaEnrollment = null;
let mfaListRequest = null;
let messageTimeout;

const monthNames = [
    "Januar",
    "Februar",
    "März",
    "April",
    "Mai",
    "Juni",
    "Juli",
    "August",
    "September",
    "Oktober",
    "November",
    "Dezember"
];


// ==========================================
// 03. HILFSFUNKTIONEN
// ==========================================

// ==========================================
// ZENTRALE FEHLERMELDUNGEN
// ==========================================

class AppError extends Error {}

function errorText(error, fallback = "Ein unerwarteter Fehler ist aufgetreten. Bitte versuche es erneut.", context = "") {
    if (error instanceof AppError) return error.message;

    const code = String(error?.code ?? "").toLowerCase();
    const name = String(error?.name ?? "");
    const message = String(error?.message ?? "").toLowerCase();
    const status = Number(error?.status ?? error?.statusCode ?? 0);

    // Keine Zugangsdaten, Fehlerobjekte oder Datenbankinhalte protokollieren.
    console.warn("Anwendungsfehler:", { code, name, status });

    if (code === "same_password" || message.includes("new password should be different")) {
        return "Das neue Passwort muss sich vom bisherigen Passwort unterscheiden.";
    }
    if (code === "invalid_credentials" || message.includes("invalid login credentials")) {
        return context === "password"
            ? "Das aktuelle Passwort ist falsch."
            : "Die E-Mail-Adresse oder das Passwort ist falsch.";
    }
    if (context === "login" && ["user_not_found", "email_not_confirmed", "user_banned"].includes(code)) {
        return "Die E-Mail-Adresse oder das Passwort ist falsch.";
    }
    
    if (code === "current_password_required") {
        return "Bitte gib dein aktuelles Passwort ein.";
    }

    if (
        code === "current_password_mismatch" ||
        code === "current_password_invalid" ||
        (context === "password" &&
            message.includes("current password") &&
            /incorrect|invalid|wrong|does not match/.test(message))
    ) {
        return "Das aktuelle Passwort ist falsch.";
    }

    const messages = {
        mfa_verification_failed: "Der Sicherheitscode ist falsch. Bitte verwende einen aktuellen Code.",
        mfa_challenge_expired: "Der Sicherheitscode ist abgelaufen. Bitte versuche es erneut.",
        mfa_factor_not_found: "Dieser Authenticator ist nicht mehr verfügbar.",
        insufficient_aal: "Bitte bestätige zuerst deine Anmeldung mit dem Sicherheitscode.",
        weak_password: "Das neue Passwort erfüllt die Sicherheitsanforderungen nicht.",
        email_not_confirmed: "Die E-Mail-Adresse wurde noch nicht bestätigt.",
        email_address_invalid: "Bitte eine gültige E-Mail-Adresse eingeben.",
        signup_disabled: "Die öffentliche Registrierung ist deaktiviert.",
        session_expired: "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.",
        session_not_found: "Deine Sitzung ist nicht mehr gültig. Bitte melde dich erneut an.",
        refresh_token_not_found: "Bitte melde dich erneut an.",
        refresh_token_already_used: "Bitte melde dich erneut an.",
        bad_jwt: "Bitte melde dich erneut an.",
        invalidjwt: "Bitte melde dich erneut an.",
        pgrst301: "Bitte melde dich erneut an.",
        reauthentication_needed: "Bitte melde dich erneut an und versuche es noch einmal.",
        reauthentication_not_valid: "Die erneute Sicherheitsbestätigung ist fehlgeschlagen.",
        over_request_rate_limit: "Zu viele Anfragen. Bitte versuche es in einigen Minuten erneut.",
        request_timeout: "Die Anfrage hat zu lange gedauert. Bitte versuche es erneut.",
        databasetimeout: "Der Server antwortet zu langsam. Bitte versuche es erneut.",
        database_timeout: "Der Server antwortet zu langsam. Bitte versuche es erneut.",
        "42501": "Du hast keine Berechtigung für diese Aktion.",
        accessdenied: "Du hast keine Berechtigung für diese Aktion.",
        unauthorized: "Du hast keine Berechtigung für diese Aktion.",
        "23505": "Ein entsprechender Eintrag ist bereits vorhanden.",
        "23503": "Der zugehörige Datensatz fehlt oder wird noch benötigt.",
        "23514": "Die eingegebenen Werte sind ungültig.",
        "23502": "Eine erforderliche Angabe fehlt.",
        "22p02": "Eine Eingabe hat ein ungültiges Format.",
        "22007": "Das Datums- oder Zeitformat ist ungültig.",
        "22008": "Das Datum oder die Uhrzeit ist ungültig.",
        nosuchkey: "Die Datei wurde nicht gefunden oder ist nicht zugänglich.",
        nosuchbucket: "Der Dateispeicher ist nicht verfügbar oder nicht zugänglich.",
        not_found: "Die Datei oder der Eintrag wurde nicht gefunden oder ist nicht zugänglich.",
        entitytoolarge: "Die Datei ist zu groß.",
        invalidmimetype: "Dieses Dateiformat wird nicht unterstützt.",
        resourcealreadyexists: "Die Datei ist bereits vorhanden.",
        keyalreadyexists: "Die Datei ist bereits vorhanden.",
        already_exists: "Die Datei ist bereits vorhanden."
    };
    if (Object.hasOwn(messages, code)) return messages[code];

    if (name === "NotAllowedError" || name === "AbortError") {
        return "Der Vorgang wurde abgebrochen, nicht erlaubt oder hat zu lange gedauert.";
    }
    if (name === "InvalidStateError") return "Der Vorgang ist im aktuellen Zustand nicht möglich.";
    if (name === "NotSupportedError") return "Diese Funktion wird auf diesem Gerät oder Browser nicht unterstützt.";
    if (name === "SecurityError") return "Der Browser hat die Aktion aus Sicherheitsgründen blockiert.";
    if (name === "AuthSessionMissingError") return "Bitte melde dich erneut an.";
    if (name === "AuthWeakPasswordError") return "Das Passwort erfüllt die Sicherheitsanforderungen nicht.";
    if (name === "SyntaxError" && context === "backup") return "Die Datensicherung enthält ungültiges JSON.";
    if ((typeof navigator !== "undefined" && navigator.onLine === false) ||
        /failed to fetch|networkerror|network request failed|load failed|fetch failed/.test(message)) {
        return "Keine Verbindung zum Server möglich. Bitte überprüfe deine Internetverbindung.";
    }
    if (status === 429) return "Zu viele Anfragen. Bitte versuche es in einigen Minuten erneut.";
    if (status === 401) return context === "login" ? fallback : "Bitte melde dich erneut an.";
    if (status === 403) return "Du hast keine Berechtigung für diese Aktion.";
    if (status === 413) return "Die Datei ist zu groß.";
    if (status >= 500) return "Der Server ist momentan nicht erreichbar oder meldet einen Fehler. Bitte versuche es später erneut.";

    return fallback;
}

function formatMoney(value) {

    return Number(value || 0).toLocaleString(
        "de-DE",
        {
            style: "currency",
            currency: "EUR"
        }
    );

}

function formatHours(minutes) {

    const total = Math.round(minutes);

    const hours = Math.floor(total / 60);
    const remaining = total % 60;

    return remaining
        ? `${hours} Std. ${remaining} Min.`
        : `${hours} Std.`;

}

function dateString(date) {

    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");

}

function formatDate(value) {

    return new Date(
        value.slice(0, 10) + "T12:00:00"
    ).toLocaleDateString("de-DE");

}

function monthTitle(date) {

    return `${monthNames[date.getMonth()]} ${date.getFullYear()}`;

}

function monthKey(year, month) {

    return `${year}-${String(month).padStart(2, "0")}`;

}

function shiftMonth(date, amount) {

    return new Date(
        date.getFullYear(),
        date.getMonth() + amount,
        1
    );

}

function nextDay(value) {

    const date = new Date(value + "T12:00:00");

    date.setDate(date.getDate() + 1);

    return dateString(date);

}

function wallTime(value) {

    return Date.parse(value.slice(0, 19) + "Z");

}

function calculateMinutes(entry) {

    const start = wallTime(entry.start_time);
    const end = wallTime(entry.end_time);

    const minutes =
        (end - start) / 60000 -
        Number(entry.break_minutes);

    return Math.max(0, minutes);

}

function calculateSalary(entry) {

    const amount =
        calculateMinutes(entry) / 60 *
        Number(entry.hourly_rate);

    return Math.round(
        (amount + Number.EPSILON) * 100
    ) / 100;

}

function summarize(list) {

    return {
        minutes: list.reduce(
            (sum, entry) => sum + calculateMinutes(entry),
            0
        ),

        salary: list.reduce(
            (sum, entry) => sum + calculateSalary(entry),
            0
        ),

        breaks: list.reduce(
            (sum, entry) =>
                sum + Number(entry.break_minutes),
            0
        ),

        days: new Set(
            list.map(entry => entry.work_date)
        ).size
    };

}

function getMonthEntries(year, month) {

    const prefix = monthKey(year, month);

    return entries.filter(
        entry => entry.work_date.startsWith(prefix)
    );

}

function node(tag, className = "", text = "") {

    const element = document.createElement(tag);

    element.className = className;
    element.textContent = text;

    return element;

}

function actionButton(text, className, handler) {

    const button = node("button", className, text);

    button.type = "button";
    button.addEventListener("click", handler);

    return button;

}

function emptyState(container, text) {

    container.replaceChildren(
        node("p", "empty-state", text)
    );

}

async function result(query) {

    const { data, error } = await query;

    if (error) throw error;

    return data;

}

function showMessage(text, type = "success") {

    const element = $("app-message");

    element.textContent = text;
    element.className = type;

    clearTimeout(messageTimeout);

    messageTimeout = setTimeout(() => {
        element.textContent = "";
    }, 7000);

}

function loginMessage(text, type = "error") {

    $("login-message").textContent = text;
    $("login-message").className = type;

}

function updateSync(text, type = "") {

    $("sync-status").textContent = text;
    $("sync-status").className = type;

}

// ==========================================
// 03A. INDIVIDUELLE DIALOGFENSTER
// ==========================================

const dialogIcons = {

    warning: "M12 3 2 21h20L12 3ZM12 9v5M12 17v.1",

    trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",

    logout: "M10 4H4v16h6M10 12h11m-4-4 4 4-4 4",

    wallet: "M3 6h16v14H3zM3 6l13-3v3M19 11h-6v5h6M15 13.5h.1",

    shield: "M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3ZM12 8v5M12 16v.1",

    restore: "M3 11a9 9 0 1 1 2 7M3 4v7h7",

    edit: "M4 20l5-1L21 7l-4-4L5 15l-1 5ZM14 6l4 4"

};

let appDialogState = null;


// DIALOGFENSTER SCHLIESSEN

function finishAppDialog(value) {

    const state = appDialogState;

    if (!state) return;

    appDialogState = null;

    if ($("app-dialog").open) {

        $("app-dialog").close();

    }

    $("app-dialog-form").reset();

    $("app-dialog-error").hidden = true;
    $("app-dialog-error").textContent = "";

    if (!authLinkRoute && (
        !isActiveAccount(state.userId, state.epoch) ||
        normalAuthBlocked
    )) {

        value = null;

    }

    state.resolve(value);

}


// DIALOGFENSTER ÖFFNEN

function showAppDialog(options) {

    const dialog = $("app-dialog");

    if (!dialog ||
        appDialogState ||
        dialog.open ||
        (!authLinkRoute && (!currentUser || normalAuthBlocked))) {

        return Promise.resolve(null);

    }

    const type = options.type || "confirm";
    const tone = options.tone || "warning";

    dialog.dataset.tone = tone;

    $("app-dialog-title").textContent =
        options.title;

    $("app-dialog-description").textContent =
        options.description || "";

    $("app-dialog-icon-path").setAttribute(
        "d",
        dialogIcons[options.icon] || dialogIcons.warning
    );

    $("app-dialog-form").reset();

    $("app-dialog-text-fields").hidden =
        type !== "text";

    $("app-dialog-payment-fields").hidden =
        type !== "payment";

    $("app-dialog-reset").hidden =
        type !== "payment" || !options.canReset;

    $("app-dialog-error").hidden = true;
    $("app-dialog-error").textContent = "";

    $("app-dialog-input-label").textContent =
        options.label || "";

    $("app-dialog-input").value =
        options.initial || "";

    $("app-dialog-payment-amount").value =
        options.amount ?? "";

    $("app-dialog-payment-date").value =
        options.date || "";

    $("app-dialog-calculated-payment").textContent =
        type === "payment"
            ? formatMoney(options.calculated)
            : "";

    const button = $("app-dialog-confirm");

    button.textContent =
        options.confirmText || "Bestätigen";

    button.className =
        tone === "danger"
            ? "button danger"
            : "button primary";

    return new Promise(resolve => {

        appDialogState = {

            resolve,

            type,

            userId: currentUser?.id,

            epoch: accountEpoch

        };

        try {

            dialog.showModal();

            const focus =
                type === "text"
                    ? $("app-dialog-input")
                    : type === "payment"
                        ? $("app-dialog-payment-amount")
                        : $("app-dialog-cancel");

            focus.focus({
                preventScroll: true
            });

            if (type === "text") {

                focus.select();

            }

        } catch {

            finishAppDialog(null);

        }

    });

}


// BESTÄTIGUNGSFENSTER

async function askConfirm(
    title,
    description,
    confirmText,
    tone = "warning",
    icon = "warning"
) {

    return (await showAppDialog({

        title,
        description,
        confirmText,
        tone,
        icon

    })) === true;

}


// TEXTEINGABEFENSTER

function askText(title, label, initial) {

    return showAppDialog({

        type: "text",

        title,
        label,
        initial,

        confirmText: "Speichern",

        tone: "primary",

        icon: "edit"

    });

}


// FEHLERMELDUNGEN IM DIALOG

function showDialogError(message, input) {

    $("app-dialog-error").textContent =
        message;

    $("app-dialog-error").hidden = false;

    input.focus();

}


// DIALOGFORMULAR VERARBEITEN

$("app-dialog-form")?.addEventListener("submit", event => {

    event.preventDefault();

    if (!appDialogState) return;

    if (appDialogState.type === "text") {

        const input = $("app-dialog-input");

        const value = input.value.trim();

        if (!value || value.length > 120) {

            return showDialogError(
                "Bitte einen Namen mit maximal 120 Zeichen eingeben.",
                input
            );

        }

        finishAppDialog(value);

    } else if (appDialogState.type === "payment") {

        const amount = $("app-dialog-payment-amount");

        const date = $("app-dialog-payment-date");

        if (
            !amount.value ||
            !amount.validity.valid ||
            !Number.isFinite(amount.valueAsNumber) ||
            amount.valueAsNumber < 0
        ) {

            return showDialogError(
                "Bitte einen gültigen Betrag eingeben.",
                amount
            );

        }

        if (
            !date.value ||
            !date.validity.valid ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date.value)
        ) {

            return showDialogError(
                "Bitte ein gültiges Auszahlungsdatum eingeben.",
                date
            );

        }

        finishAppDialog({

            amount: amount.valueAsNumber,

            date: date.value

        });

    } else {

        finishAppDialog(true);

    }

});


// LOHNAUSZAHLUNG ZURÜCKSETZEN

$("app-dialog-reset")?.addEventListener("click", () => {

    if (
        appDialogState?.type === "payment" &&
        !$("app-dialog-reset").hidden
    ) {

        finishAppDialog({
            reset: true
        });

    }

});


// DIALOG ABBRECHEN

$("app-dialog-cancel")?.addEventListener("click", () => {

    finishAppDialog(null);

});


// ESCAPE-TASTE

$("app-dialog")?.addEventListener("cancel", event => {

    event.preventDefault();

    finishAppDialog(null);

});


// EXTERN GESCHLOSSENES DIALOGFENSTER

$("app-dialog")?.addEventListener("close", () => {

    if (!$("app-dialog").open) {

        finishAppDialog(null);

    }

});
// ==========================================
// 04. ANMELDUNG
// ==========================================

function supportsPasskeys() {
    return window.isSecureContext &&
        typeof window.PublicKeyCredential === "function" &&
        Boolean(navigator.credentials) &&
        typeof supabase.auth.signInWithPasskey === "function" &&
        typeof supabase.auth.registerPasskey === "function" &&
        typeof supabase.auth.passkey?.list === "function";
}

function setLoginBusy(value) {
    loginBusy = value;
    const button = $("login-form").querySelector('button[type="submit"]');
    button.disabled = value;
    button.textContent = value ? "Anmeldung läuft ..." : "Anmelden";
    $("passkey-login-button").disabled = value || !supportsPasskeys();
    $("forgot-password-button").disabled = value;
    const toggle = $("login-form").querySelector(".password-toggle");
    if (toggle) toggle.disabled = value;
    if (value) hidePasswordFields($("login-form"));
}

$("login-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (loginBusy || normalAuthChecking || mfaChallenge || authLinkRoute || $("login-form").hidden) return;
    setLoginBusy(true);
    loginMessage("");
    try {
        await result(supabase.auth.signInWithPassword({
            email: $("login-email").value.trim(),
            password: $("login-password").value
        }));
        $("login-password").value = "";
    } catch (error) {
        loginMessage(errorText(error, "Anmeldung fehlgeschlagen. Bitte versuche es erneut.", "login"));
    } finally {
        setLoginBusy(false);
    }
});

$("passkey-login-button").addEventListener("click", async () => {
    if (loginBusy || normalAuthChecking || mfaChallenge || authLinkRoute || $("login-form").hidden || !supportsPasskeys()) return;
    setLoginBusy(true);
    loginMessage("");
    try {
        await result(supabase.auth.signInWithPasskey());
        $("login-password").value = "";
    } catch (error) {
        loginMessage(errorText(error, "Passkey-Anmeldung fehlgeschlagen.") +
            " Du kannst dich weiterhin mit deinem Passwort anmelden.");
    } finally {
        setLoginBusy(false);
    }
});

function isActiveAccount(userId, epoch) {
    return Boolean(userId) && currentUser?.id === userId && accountEpoch === epoch;
}

async function activateUser(user) {
    if (user && currentUser?.id === user.id) {
        currentUser = user;
        $("account-email").textContent = user.email || "";
        $("app").hidden = false;
        $("floating-add-button").hidden =
            !$("account").hidden || normalAuthBlocked;

        updateAvatarControls();
        $("login-screen").hidden = true;
        return;
    }

    // Bei jedem Kontowechsel alte Daten und laufende Anzeigefunktionen invalidieren.
    finishAppDialog(null);

    accountEpoch++;
    const epoch = accountEpoch;
    currentUser = user || null;
    refreshPromise = null;
    entries = [];
    payments = [];
    trashEntries = [];
    trashLoaded = false;
    pendingTrash = null;
    settings = { ...defaults };
    selectedDay = null;
    settingsDirty = false;
    themeDirty = false;
    pendingTheme = null;
    stopSettingsRealtime();
    pendingGlassStyle = null;
    pendingGlassIntensity = null;
    accentDraft = null;
    pendingAccent = null;
    profileDirty = false;
    dashboardMonth = new Date();
    calendarMonth = new Date();
    statisticsYear = new Date().getFullYear();

    $("app").hidden = true;
    $("floating-add-button").hidden = true;
    $("login-password").value = "";
    hidePasswordFields();
    if (!user) $("login-email").value = "";
    $("app-message").textContent = "";
    clearTimeout(messageTimeout);
    resetAccountUI();
    $("account-email").textContent = user?.email || "";
    applyTheme(defaults.theme);
    applyGlassStyle(defaults.glass_style);
    applyGlassIntensity(defaults.glass_intensity);
    resetEntryForm();
    renderAll();
    updateSync(user ? "Synchronisierung läuft ..." : "Nicht verbunden");

    $("login-screen").hidden = Boolean(user);
    if (!user) return;

    $("app").hidden = false;
    $("floating-add-button").hidden = false;
    showPage("dashboard");
    await refreshData(true);
    if (isActiveAccount(user.id, epoch)) {
    if (!entryFormHasChanges()) resetEntryForm();
        startSettingsRealtime(user.id, epoch);
    }
}

supabase.auth.onAuthStateChange((event, session) => {
    if (!authLinkRoute) scheduleNormalAuth(session);
});

$("logout-button").addEventListener(
    "click",
    async () => {

        if (busy || passkeyBusy || passwordBusy || mfaManageBusy) {
            showMessage("Bitte den laufenden Vorgang abschließen.", "error");
            return;
        }
                if (!currentUser || normalAuthBlocked) return;

        const userId = currentUser.id;
        const epoch = accountEpoch;

        if (!await askConfirm(
            "Abmelden?",
            "Deine gespeicherten Daten bleiben erhalten.",
            "Abmelden",
            "danger",
            "logout"
        )) return;

        if (!isActiveAccount(userId, epoch) ||
            busy ||
            passkeyBusy ||
            passwordBusy ||
            mfaManageBusy ||
            normalAuthBlocked) return;

        try {

            await result(
                supabase.auth.signOut({
                    scope: "local"
                })
            );

        } catch (error) {

            showMessage(errorText(error, "Abmeldung fehlgeschlagen. Bitte versuche es erneut."), "error");

        }

    }
);


// ==========================================
// 05. DATEN LADEN UND SYNCHRONISIEREN
// ==========================================

async function loadAll(table, userId) {

    const rows = [];
    const pageSize = 500;

    for (let offset = 0; ; offset += pageSize) {

        const page = await result(
            supabase
                .from(table)
                .select("*")
                .eq("user_id", userId)
                .order("id")
                .range(offset, offset + pageSize - 1)
        );

        rows.push(...page);

        if (page.length < pageSize) break;

    }

    return rows;

}

async function refreshData(force = false) {

    if (!currentUser || normalAuthBlocked) return false;

    if (busy && !force) return false;

    if (refreshPromise) return refreshPromise;

    if (!navigator.onLine) {

        updateSync(
            "Offline – keine Synchronisierung möglich",
            "offline"
        );

        return false;

    }

    const userId = currentUser.id;
    const epoch = accountEpoch;

    const request = Promise.resolve().then(async () => {

        try {

            updateSync("Synchronisierung läuft ...");

            const [
                savedSettings,
                savedEntries,
                savedPayments,
                savedTrashEntries
            ] = await Promise.all([

                result(
                    supabase
                        .from("user_settings")
                        .select("*")
                        .eq("user_id", userId)
                        .maybeSingle()
                ),

                loadAll("work_entries", userId),

                loadAll("payments", userId),
                loadAll("work_entries_trash", userId)

            ]);

            if (!isActiveAccount(userId, epoch) || normalAuthBlocked) {
                return false;
            }

            settings = {
                ...defaults,
                ...(savedSettings || {})
            };

            entries = savedEntries.sort(
                (a, b) =>
                    b.start_time.localeCompare(a.start_time)
            );

            payments = savedPayments;
            trashEntries = savedTrashEntries.sort((a, b) =>
                Date.parse(b.deleted_at) - Date.parse(a.deleted_at));
            trashLoaded = true;
            renderAll();

            if (
                !$("entry-id").value &&
                !$("entry-hourly-rate").value
            ) {

                $("entry-hourly-rate").value =
                    settings.hourly_rate;

            }

            updateSync(
                "Synchronisiert · " +
                new Date().toLocaleTimeString("de-DE"),
                "connected"
            );

            return true;

        } catch (error) {

            if (isActiveAccount(userId, epoch)) {
                trashLoaded = false;
                renderTrash();
                updateSync(
                    "Synchronisierung fehlgeschlagen",
                    "offline"
                );

                showMessage(errorText(error, "Synchronisierung fehlgeschlagen. Bitte versuche es erneut."), "error");

            }

            return false;

        } finally {

            if (refreshPromise === request) refreshPromise = null;

        }

    });

    refreshPromise = request;
    return request;

}

async function saveOperation(operation, message) {

    if (busy || !currentUser || mfaManageBusy || normalAuthBlocked) return false;

    if (!navigator.onLine) {

        showMessage(
            "Zum Speichern wird eine Internetverbindung benötigt.",
            "error"
        );

        return false;

    }

    busy = true;

    const userId = currentUser.id;
    const epoch = accountEpoch;

    try {

        if (refreshPromise) {
            await refreshPromise;
        }

        if (!isActiveAccount(userId, epoch) || normalAuthBlocked) {
            throw new AppError("Bitte bestätige zuerst deine Anmeldung erneut.");
        }

        await operation(userId);

        if (!isActiveAccount(userId, epoch)) return false;
        const synchronized = await refreshData(true);
        if (!isActiveAccount(userId, epoch)) return false;
        showMessage(
            synchronized ? message : "Gespeichert, aber Datenabgleich fehlgeschlagen.",
            synchronized ? "success" : "error"
        );
        return true;

    } catch (error) {

        if (isActiveAccount(userId, epoch)) showMessage(errorText(error, "Speichern fehlgeschlagen. Bitte versuche es erneut."), "error");

        return false;

    } finally {

        busy = false;

    }

}

window.addEventListener("online", recheckNormalAuth);

window.addEventListener("offline", () => {
    updateSync("Offline – Änderungen können nicht gespeichert werden", "offline");
});

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) recheckNormalAuth();
});

window.addEventListener("focus", recheckNormalAuth);
window.addEventListener("pageshow", () => {
    if (!document.hidden) recheckNormalAuth();
});

setInterval(() => {
    if (!document.hidden && normalSession) recheckNormalAuth();
}, 30000);

// ECHTZEITSYNCHRONISIERUNG DER BENUTZEREINSTELLUNGEN

function stopSettingsRealtime() {
    clearTimeout(settingsRealtimeTimer);
    settingsRealtimeTimer = null;
    const channel = settingsRealtimeChannel;
    settingsRealtimeChannel = null;
    if (channel) {
        supabase.removeChannel(channel).catch(() => {
            console.warn("Realtime-Kanal konnte nicht vollständig entfernt werden.");
        });
    }
}

function startSettingsRealtime(userId, epoch) {
    if (authLinkRoute || normalAuthBlocked || !isActiveAccount(userId, epoch)) return;
    stopSettingsRealtime();
    try {
        const channel = supabase.channel(`settings-${userId}-${epoch}-${crypto.randomUUID()}`);
        settingsRealtimeChannel = channel;
        const active = () => settingsRealtimeChannel === channel && isActiveAccount(userId, epoch);
        const schedule = () => {
            if (!active() || document.hidden || !navigator.onLine || settingsRealtimeTimer !== null) return;
            settingsRealtimeTimer = setTimeout(() => {
                settingsRealtimeTimer = null;
                if (!active() || document.hidden || !navigator.onLine) return;
                if (busy || refreshPromise) {
                    schedule();
                    return;
                }
                refreshData();
            }, 300);
        };
        const filter = { schema: "public", table: "user_settings", filter: `user_id=eq.${userId}` };
        channel
            .on("postgres_changes", { ...filter, event: "INSERT" }, schedule)
            .on("postgres_changes", { ...filter, event: "UPDATE" }, schedule)
            .subscribe(status => {
                if (!active()) return;
                if (status === "SUBSCRIBED") schedule();
                else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
                    console.warn("Realtime nicht verbunden; regulärer Datenabgleich bleibt aktiv.");
                }
            });
    } catch {
        stopSettingsRealtime();
        console.warn("Realtime konnte nicht gestartet werden; regulärer Datenabgleich bleibt aktiv.");
    }
}

// ==========================================
// 06. NAVIGATION
// ==========================================

function showPage(pageName) {

    if (pageName !== "account") {

        closeAvatarDialog();

        avatarSelection = null;

        hidePasswordFields($("password-form"));

    }

    document.querySelectorAll(".page")
        .forEach(page => {
            page.hidden = page.id !== pageName;
        });

    document.querySelectorAll(".nav-item")
        .forEach(button => {

            const active =
                button.dataset.page === pageName;

            button.classList.toggle("active", active);

            if (active) {
                button.setAttribute("aria-current", "page");
            } else {
                button.removeAttribute("aria-current");
            }

        });

    const accountButton = $("quick-account");

    if (pageName === "account") {

        accountButton.setAttribute("aria-current", "page");

    } else {

        accountButton.removeAttribute("aria-current");

    }

    $("floating-add-button").hidden =
        !currentUser ||
        normalAuthBlocked ||
        pageName === "account";

    window.scrollTo({
        top: 0,
        behavior: "instant"
    });

}

document.querySelectorAll(".nav-item")
    .forEach(button => {

        button.addEventListener("click", () => {
            showPage(button.dataset.page);
        });

    });


// BENUTZERKONTO ÖFFNEN

$("quick-account").addEventListener("click", () => {

    if (!currentUser || normalAuthBlocked) return;

    showPage("account");

});

function entryFormSnapshot() {
    return JSON.stringify([
        $("entry-id").value, $("work-date").value,
        $("start-time").value, $("end-time").value,
        $("overnight").checked, $("break-minutes").value,
        $("entry-hourly-rate").value, $("entry-notes").value
    ]);
}

function entryFormHasChanges() {
    return entryFormBaseline !== null && entryFormSnapshot() !== entryFormBaseline;
}

async function confirmEntryDiscard() {

    return !entryFormHasChanges() || await askConfirm(
        "Ungespeicherte Arbeitszeit",
        "Deine noch nicht gespeicherten Änderungen gehen verloren.",
        "Änderungen verwerfen"
    );

}

async function openNewEntry(date = dateString(new Date())) {

    if (!currentUser || busy || normalAuthBlocked) return;

    const userId = currentUser.id;
    const epoch = accountEpoch;

    if (!await confirmEntryDiscard() ||
        !isActiveAccount(userId, epoch) ||
        busy ||
        normalAuthBlocked) return;
    resetEntryForm(date);
    showPage("entries");
    $("work-date").focus({ preventScroll: true });
}

$("quick-add-button").addEventListener("click", () => openNewEntry());
$("floating-add-button").addEventListener("click", () => openNewEntry());

// ==========================================
// 07. MONATSÜBERSICHT
// ==========================================

function renderDashboard() {

    const year = dashboardMonth.getFullYear();
    const month = dashboardMonth.getMonth() + 1;

    const list = getMonthEntries(year, month);
    const totals = summarize(list);

    $("current-month").textContent =
        monthTitle(dashboardMonth);

    $("monthly-salary").textContent =
        formatMoney(totals.salary);

    $("monthly-hours").textContent =
        formatHours(totals.minutes);

    $("monthly-days").textContent =
        totals.days;

    $("monthly-breaks").textContent =
        `${totals.breaks} Min.`;

    $("current-hourly-rate").textContent =
        formatMoney(settings.hourly_rate);

    const payment = payments.find(
        item => item.year === year &&
                item.month === month
    );

    const status = $("payment-status");

    status.classList.toggle(
        "paid",
        Boolean(payment?.paid)
    );

    status.textContent = payment?.paid

        ? `${formatMoney(payment.amount)} ausgezahlt`

        : "Noch keine Auszahlung erfasst";

    renderEntryList(
        $("recent-entries"),
        list.slice(0, 5),
        false
    );

}

$("previous-month").addEventListener(
    "click",
    () => {

        dashboardMonth = shiftMonth(dashboardMonth, -1);

        renderDashboard();

    }
);

$("next-month").addEventListener(
    "click",
    () => {

        dashboardMonth = shiftMonth(dashboardMonth, 1);

        renderDashboard();

    }
);


// ==========================================
// 08. ARBEITSZEITERFASSUNG
// ==========================================

function resetEntryForm(date = dateString(new Date())) {

    $("entry-form").reset();

    $("entry-id").value = "";
    $("work-date").value = date;

    $("start-time").value = "";
    $("end-time").value = "";

    $("overnight").checked = false;

    $("break-minutes").value =
        settings.default_break_minutes;

    $("entry-hourly-rate").value =
        settings.hourly_rate;

    $("entry-notes").value = "";

    $("entry-form-title").textContent =
        "Neue Arbeitszeit";

    $("cancel-edit").hidden = true;

    updateCalculationPreview();
    entryFormBaseline = entryFormSnapshot();

}

function readEntryForm() {

    const date = $("work-date").value;
    const start = $("start-time").value;
    const end = $("end-time").value;

    const overnight = $("overnight").checked;

    const breakMinutes =
        Number($("break-minutes").value);

    const hourlyRate =
        Number($("entry-hourly-rate").value);

    if (!date || !start || !end) {

        throw new AppError(
            "Bitte Datum, Arbeitsbeginn und Arbeitsende eintragen."
        );

    }

    if (
        !Number.isInteger(breakMinutes) ||
        breakMinutes < 0 ||
        !Number.isFinite(hourlyRate) ||
        hourlyRate < 0 ||
        $("break-minutes").value === "" ||
        $("entry-hourly-rate").value === ""
    ) {

        throw new AppError(
            "Bitte gültige Pausenzeit und Stundenlohn eingeben."
        );

    }

    const entry = {

        work_date: date,

        start_time: `${date}T${start}:00`,

        end_time:
            `${overnight ? nextDay(date) : date}T${end}:00`,

        break_minutes: breakMinutes,

        hourly_rate: hourlyRate,

        notes: $("entry-notes").value.trim()

    };

    const duration =
        (wallTime(entry.end_time) -
         wallTime(entry.start_time)) / 60000;

    if (
        !Number.isFinite(duration) ||
        duration <= 0
    ) {

        throw new AppError(
            "Das Arbeitsende muss nach dem Arbeitsbeginn liegen."
        );

    }

    if (breakMinutes > duration) {

        throw new AppError(
            "Die Pause darf nicht länger als die Arbeitszeit sein."
        );

    }

    return entry;

}

function updateCalculationPreview() {

    try {

        const entry = readEntryForm();

        $("calculated-hours").textContent =
            formatHours(calculateMinutes(entry));

        $("calculated-salary").textContent =
            formatMoney(calculateSalary(entry));

    } catch {

        $("calculated-hours").textContent = "–";
        $("calculated-salary").textContent = "–";

    }

}

$("entry-form").addEventListener(
    "input",
    updateCalculationPreview
);

$("entry-form").addEventListener(
    "change",
    updateCalculationPreview
);

$("entry-form").addEventListener(
    "submit",
    async event => {

        event.preventDefault();

        if (busy) return;

        let entry;

        try {

            entry = readEntryForm();

        } catch (error) {

            showMessage(errorText(error), "error");

            return;

        }

        const id = $("entry-id").value;

        const overlapping = entries.some(item =>

            item.id !== id &&

            wallTime(entry.start_time) <
                wallTime(item.end_time) &&

            wallTime(entry.end_time) >
                wallTime(item.start_time)

        );

        if (overlapping) {

                        const userId = currentUser?.id;
            const epoch = accountEpoch;

            const confirmed = await askConfirm(
                "Arbeitszeit überschneidet sich",
                "Diese Schicht überschneidet sich mit einer bereits erfassten Arbeitszeit. Trotzdem speichern?",
                "Trotzdem speichern"
            );

            if (!confirmed ||
                !isActiveAccount(userId, epoch) ||
                busy ||
                normalAuthBlocked) return;

        }

        const saved = await saveOperation(
            async userId => {

                if (id) {

                    const updated = await result(
                        supabase
                            .from("work_entries")
                            .update(entry)
                            .eq("id", id)
                            .eq("user_id", userId)
                            .select("id")
                    );

                    if (!updated.length) {

                        throw new AppError(
                            "Der Eintrag wurde nicht gefunden."
                        );

                    }

                } else {

                    await result(
                        supabase
                            .from("work_entries")
                            .insert({
                                ...entry,
                                user_id: userId
                            })
                    );

                }

            },
            "Arbeitszeit erfolgreich gespeichert."
        );

        if (saved && currentUser) {

            resetEntryForm();

        }

    }
);

async function editEntry(id) {

    if (!currentUser || busy || normalAuthBlocked ||
        !entries.some(item => item.id === id)) return;

    const userId = currentUser.id;
    const epoch = accountEpoch;

    if (!await confirmEntryDiscard() ||
        !isActiveAccount(userId, epoch) ||
        busy ||
        normalAuthBlocked) return;

    const entry = entries.find(
        item => item.id === id
    );

    if (!entry) return;

    $("entry-id").value = entry.id;

    $("work-date").value = entry.work_date;

    $("start-time").value =
        entry.start_time.slice(11, 16);

    $("end-time").value =
        entry.end_time.slice(11, 16);

    $("overnight").checked =
        entry.start_time.slice(0, 10) !==
        entry.end_time.slice(0, 10);

    $("break-minutes").value =
        entry.break_minutes;

    $("entry-hourly-rate").value =
        entry.hourly_rate;

    $("entry-notes").value =
        entry.notes || "";

    $("entry-form-title").textContent =
        "Arbeitszeit bearbeiten";

    $("cancel-edit").hidden = false;

    updateCalculationPreview();
    entryFormBaseline = entryFormSnapshot();

    showPage("entries");

}

async function deleteEntry(id) {
    const userId = currentUser?.id;
    const epoch = accountEpoch;
    if (!userId || busy || normalAuthBlocked || !entries.some(entry => entry.id === id)) return;
        if (!await askConfirm(
        "Arbeitszeit löschen?",
        "Die Arbeitszeit wird in den Papierkorb verschoben und kann innerhalb von 30 Tagen wiederhergestellt werden.",
        "In den Papierkorb verschieben",
        "danger",
        "trash"
    )) return;

    if (!isActiveAccount(userId, epoch) || normalAuthBlocked || busy) return;

    const saved = await saveOperation(async () => {
        const count = await result(supabase.rpc("trash_work_entry", { p_entry_id: id }));
        if (count !== 1) throw new AppError("Der Eintrag wurde nicht gefunden.");
    }, "Arbeitszeit in den Papierkorb verschoben.");

    if (saved && isActiveAccount(userId, epoch) && $("entry-id").value === id) {
        resetEntryForm();
    }
}

$("cancel-edit").addEventListener(
    "click",
        async () => {

        if (!currentUser || busy || normalAuthBlocked) return;

        const userId = currentUser.id;
        const epoch = accountEpoch;

        if (await confirmEntryDiscard() &&
            isActiveAccount(userId, epoch) &&
            !busy &&
            !normalAuthBlocked) {

            resetEntryForm();

        }

    }
);


// ==========================================
// 09. ARBEITSZEITLISTEN
// ==========================================

function renderEntryList(
    container,
    list,
    editable = true,
    inTrash = false
) {

    container.replaceChildren();

    if (!list.length) {

        emptyState(
            container,
            "Noch keine Arbeitszeiten erfasst."
        );

        return;

    }

    list.forEach(entry => {

        const date = new Date(
            entry.work_date + "T12:00:00"
        );

        const item = node("div", "entry-item");

        const dateBox = node("div", "entry-date");

        dateBox.append(

            node(
                "span",
                "",
                date.toLocaleDateString(
                    "de-DE",
                    { weekday: "short" }
                )
            ),

            node("strong", "", date.getDate())

        );

        const info = node("div", "entry-info");

        const overnight =
            entry.start_time.slice(0, 10) !==
            entry.end_time.slice(0, 10);

        const time =
            entry.start_time.slice(11, 16) +
            " – " +
            entry.end_time.slice(11, 16) +
            (overnight ? " (+1 Tag)" : "");

        info.append(

            node("h4", "", time),

            node(
                "p",
                "",
                formatDate(entry.work_date) +
                " · " +
                formatHours(calculateMinutes(entry))
            ),

            node(
                "p",
                "",
                `${entry.break_minutes} Min. Pause`
            ),

            node(
                "p",
                "",
                `${formatMoney(entry.hourly_rate)} / Std.`
            )

        );

        if (entry.notes) {

            info.append(
                node("p", "entry-meta", entry.notes)
            );

        }

        const amount = node(
            "div",
            "entry-amount",
            formatMoney(calculateSalary(entry))
        );

        item.append(dateBox, info, amount);

            if (inTrash) {
            item.classList.add("trash-entry");
            info.append(
                node("p", "entry-meta", "Gelöscht: " + trashDateTime(entry.deleted_at)),
                node("p", "entry-meta trash-expiry", "Löschfrist: " + trashExpiry(entry))
            );
            item.append(trashEntryActions(entry));
        } else if (editable) {

            const actions = node(
                "div",
                "entry-actions"
            );

            actions.append(

                actionButton(
                    "Bearbeiten",
                    "",
                    () => editEntry(entry.id)
                ),

                actionButton(
                    "Löschen",
                    "delete-button",
                    () => deleteEntry(entry.id)
                )

            );

            item.append(actions);

        }

        container.append(item);

    });

}

function renderEntries() {

    renderEntryList(
        $("entries-list"),
        entries,
        true
    );

}


// ==========================================
// 10. KALENDER
// ==========================================

function renderCalendar() {

    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();

    const firstDay = new Date(year, month, 1);

    const lastDay = new Date(
        year,
        month + 1,
        0
    ).getDate();

    const offset =
        (firstDay.getDay() + 6) % 7;

    const container = $("calendar-grid");

    container.replaceChildren();

    $("calendar-month").textContent =
        monthTitle(calendarMonth);

    for (let i = 0; i < offset; i++) {

        container.append(
            node("div", "calendar-day empty")
        );

    }

    for (let day = 1; day <= lastDay; day++) {

        const date = new Date(year, month, day);
        const value = dateString(date);

        const weekday = date.getDay() || 7;

        const dayEntries = entries.filter(
            entry => entry.work_date === value
        );

        const button = actionButton(

            String(day),

            "calendar-day",

            () => {

                selectedDay = value;

                renderCalendar();

            }

        );

        button.setAttribute(
            "aria-label",
            formatDate(value)
        );

        if (settings.work_days.includes(weekday)) {

            button.classList.add("workday");

        }

        if (dayEntries.length) {

            button.classList.add("has-entry");

            const minutes =
                summarize(dayEntries).minutes;

            button.append(

                node(
                    "small",
                    "",
                    `${(minutes / 60).toLocaleString(
                        "de-DE",
                        { maximumFractionDigits: 1 }
                    )} h`
                )

            );

        }

        if (value === dateString(new Date())) {

            button.classList.add("today");

        }

        if (value === selectedDay) {

            button.classList.add("selected");

        }

        container.append(button);

    }

    renderCalendarDetails();

}

function renderCalendarDetails() {

    const container = $("calendar-day-details");

    container.replaceChildren();

    if (!selectedDay) {

        emptyState(
            container,
            "Wähle einen Tag im Kalender aus."
        );

        return;

    }

    const list = entries.filter(
        entry => entry.work_date === selectedDay
    );

    container.append(
        node("h3", "", formatDate(selectedDay))
    );

    const details = node("div");

    renderEntryList(details, list, true);

    container.append(details);

    container.append(

        actionButton(

            "+ Arbeitszeit hinzufügen",

            "button primary",

            () => openNewEntry(selectedDay)

        )

    );

}

$("calendar-previous").addEventListener(
    "click",
    () => {

        calendarMonth = shiftMonth(calendarMonth, -1);

        selectedDay = null;

        renderCalendar();

    }
);

$("calendar-next").addEventListener(
    "click",
    () => {

        calendarMonth = shiftMonth(calendarMonth, 1);

        selectedDay = null;

        renderCalendar();

    }
);


// ==========================================
// 11. JAHRESSTATISTIKEN
// ==========================================

function renderStatistics() {

    const list = entries.filter(
        entry => entry.work_date.startsWith(
            String(statisticsYear) + "-"
        )
    );

    const totals = summarize(list);

    $("statistics-year").textContent =
        statisticsYear;

    $("yearly-salary").textContent =
        formatMoney(totals.salary);

    $("yearly-hours").textContent =
        formatHours(totals.minutes);

    $("yearly-days").textContent =
        totals.days;

    renderMonthlyChart();

    renderPayments();

}

function renderMonthlyChart() {

    const container = $("monthly-chart");

    container.replaceChildren();

    const values = monthNames.map(
        (_, index) => summarize(

            getMonthEntries(
                statisticsYear,
                index + 1
            )

        ).salary
    );

    const maximum = Math.max(1, ...values);

    values.forEach((amount, index) => {

        const row = node("div", "chart-row");

        const label = node(

            "span",

            "chart-label",

            monthNames[index].slice(0, 3)

        );

        const track = node("div", "chart-track");

        const bar = node("div", "chart-bar");

        bar.style.width =
            `${amount / maximum * 100}%`;

        track.append(bar);

        row.append(

            label,

            track,

            node(
                "span",
                "chart-value",
                formatMoney(amount)
            )

        );

        container.append(row);

    });

}

$("previous-year").addEventListener(
    "click",
    () => {

        if (statisticsYear > 2000) {

            statisticsYear--;

            renderStatistics();

        }

    }
);

$("next-year").addEventListener(
    "click",
    () => {

        statisticsYear++;

        renderStatistics();

    }
);


// ==========================================
// 12. LOHNAUSZAHLUNGEN
// ==========================================

function renderPayments() {

    const container = $("payments-list");

    container.replaceChildren();

    monthNames.forEach((name, index) => {

        const month = index + 1;

        const calculated = summarize(

            getMonthEntries(
                statisticsYear,
                month
            )

        ).salary;

        const payment = payments.find(
            item =>
                item.year === statisticsYear &&
                item.month === month
        );

        const row = node("div", "payment-item");

        const info = node("div");

        info.append(

            node("strong", "", name),

            node(
                "p",
                "entry-meta",
                "Berechnet: " + formatMoney(calculated)
            )

        );

        if (payment?.paid) {

            info.append(

                node(
                    "p",
                    "entry-meta",
                    "Ausgezahlt: " +
                    formatMoney(payment.amount)
                )

            );

            if (payment.payment_date) {

                info.append(

                    node(
                        "p",
                        "entry-meta",
                        formatDate(payment.payment_date)
                    )

                );

            }

        }

        const badge = node(

            "span",

            payment?.paid
                ? "payment-badge paid"
                : "payment-badge unpaid",

            payment?.paid
                ? "Ausgezahlt"
                : "Offen"

        );

        const button = actionButton(

            payment?.paid
                ? "Bearbeiten"
                : "Auszahlung erfassen",

            "button secondary",

            () => editPayment(
                statisticsYear,
                month,
                calculated,
                payment
            )

        );

        row.append(info, badge, button);

        container.append(row);

    });

}

async function editPayment(
    year,
    month,
    calculated,
    existing
) {

        if (!currentUser || busy || normalAuthBlocked) return;

    const userId = currentUser.id;
    const epoch = accountEpoch;

    const answer = await showAppDialog({

        type: "payment",

        title: existing?.paid
            ? "Auszahlung bearbeiten"
            : "Auszahlung erfassen",

        description:
            `${monthNames[month - 1]} ${year} – tatsächlich ausgezahlten Lohn erfassen.`,

        confirmText: "Auszahlung speichern",

        tone: "success",
        icon: "wallet",

        calculated,

        amount: Number(
            existing?.amount ?? calculated
        ).toFixed(2),

        date: existing?.payment_date ||
            dateString(new Date()),

        canReset: Boolean(existing?.paid)

    });

    if (!answer || !isActiveAccount(userId, epoch) || normalAuthBlocked || busy) return;

    if (answer.reset) {

        if (!existing || !await askConfirm(
            "Auszahlung zurücksetzen?",
            "Die Auszahlung wird wieder als offen markiert.",
            "Zurücksetzen",
            "warning",
            "restore"
        )) return;

        if (!isActiveAccount(userId, epoch) || normalAuthBlocked) return;

        await saveOperation(

            async uid => {

                await result(
                    supabase
                        .from("payments")
                        .update({
                            paid: false,
                            payment_date: null
                        })
                        .eq("id", existing.id)
                        .eq("user_id", uid)
                );

            },

            "Auszahlung zurückgesetzt."

        );

        return;

    }

    await saveOperation(

        async uid => {

            await result(

                supabase
                    .from("payments")
                    .upsert({

                        user_id: uid,
                        year,
                        month,
                        amount: answer.amount,
                        paid: true,
                        payment_date: answer.date

                    }, {

                        onConflict: "user_id,year,month"

                    })

            );

        },

        "Lohnauszahlung gespeichert."

    );

}


// ==========================================
// 13. PERSÖNLICHE EINSTELLUNGEN
// ==========================================

function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const dark = theme === "dark" ||
        (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);

    const quickTheme = $("quick-theme");
    if (quickTheme) {
        quickTheme.value = theme;
        const label = dark ? "Zum Hellmodus wechseln" : "Zum Dunkelmodus wechseln";
        quickTheme.setAttribute("aria-label", label);
        quickTheme.title = label;
    }

    document.querySelector('meta[name="theme-color"]').content =
        dark ? "#101012" : "#f2f2f7";
    renderAccentColor();
}

function applyGlassStyle(value) {
    const glassStyle = value === "glass" ? "glass" : "solid";
    document.documentElement.dataset.glassStyle = glassStyle;
    document.querySelectorAll('input[name="glass-style"]').forEach(radio => {
        radio.checked = radio.value === glassStyle;
    });
    updateGlassIntensityAvailability();
}

function renderTheme() {
    const selection = $("theme-selection");
    const theme = pendingTheme?.value ?? (themeDirty ? selection.value : settings.theme);

    selection.value = theme;

    document.querySelectorAll(".theme-option").forEach(button => {
        const active = button.dataset.theme === theme;
        button.setAttribute("aria-checked", String(active));
        button.tabIndex = active ? 0 : -1;
        button.disabled = selection.disabled;
    });

    applyTheme(theme);
}

function renderSettings() {
    applyGlassStyle(
        pendingGlassStyle?.userId === currentUser?.id && pendingGlassStyle
            ? pendingGlassStyle.value : settings.glass_style
    );
    applyGlassIntensity(pendingGlassIntensity?.userId === currentUser?.id && pendingGlassIntensity
        ? pendingGlassIntensity.value : settings.glass_intensity);
    renderTheme();
    if (settingsDirty) return;

    $("settings-hourly-rate").value = settings.hourly_rate;
    $("default-break").value = settings.default_break_minutes;
    document.querySelectorAll('input[name="work-day"]').forEach(checkbox => {
        checkbox.checked = settings.work_days.includes(Number(checkbox.value));
    });
}

$("settings-form").addEventListener("input", event => {
    if (event.target.id !== "theme-selection") settingsDirty = true;
});

$("theme-selection").addEventListener("change", () => {
    themeDirty = true;
    renderTheme();
});


// THEME-PICKER

const themeOptions = Array.from(document.querySelectorAll(".theme-option"));

function chooseTheme(theme) {
    const selection = $("theme-selection");
    if (!currentUser || normalAuthBlocked || busy || selection.disabled) return false;
    if (!["system", "light", "dark"].includes(theme)) return false;

    selection.value = theme;
    selection.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
}

themeOptions.forEach((button, index) => {
    button.addEventListener("click", () => {
        chooseTheme(button.dataset.theme);
    });

    button.addEventListener("keydown", event => {
        const direction = {
            ArrowRight: 1,
            ArrowDown: 1,
            ArrowLeft: -1,
            ArrowUp: -1
        }[event.key];

        if (!direction) return;
        event.preventDefault();

        const next = themeOptions[
            (index + direction + themeOptions.length) % themeOptions.length
        ];

        if (chooseTheme(next.dataset.theme)) next.focus();
    });
});

matchMedia(
    "(prefers-color-scheme: dark)"
).addEventListener("change", () => {

    applyTheme(
        document.documentElement.dataset.theme || "system"
    );

});

$("quick-theme")?.addEventListener("click", async event => {
    const quickTheme = event.currentTarget;
    const userId = currentUser?.id;
    const epoch = accountEpoch;
    if (!userId || busy || quickTheme.disabled) return;

    const previousTheme = document.documentElement.dataset.theme || settings.theme;
    const currentlyDark = previousTheme === "dark" ||
        (previousTheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    const theme = currentlyDark ? "light" : "dark";
    const themeSelection = $("theme-selection");
    const previousSelection = themeSelection.value;
    const pending = { value: theme };
    pendingTheme = pending;

    quickTheme.disabled = true;
    themeSelection.disabled = true;
    renderTheme();

    try {
        const saved = await saveOperation(async id => {
            await updateUserSettings(id, { theme });
            if (isActiveAccount(userId, epoch)) settings.theme = theme;
        }, "Erscheinungsbild gespeichert.");

        if (!isActiveAccount(userId, epoch)) return;
        if (saved) themeDirty = false;
        else if (themeDirty) themeSelection.value = previousSelection;
    } finally {
        if (pendingTheme === pending) pendingTheme = null;
        quickTheme.disabled = false;
        themeSelection.disabled = false;
        if (isActiveAccount(userId, epoch)) renderTheme();
    }
});

// OBERFLÄCHENDESIGN AUTOMATISCH SPEICHERN

document.querySelectorAll('input[name="glass-style"]')
    .forEach(radio => {

        radio.addEventListener("change", async event => {

            const glassStyle = event.currentTarget.value;
            const userId = currentUser?.id;

            if (!userId || busy ||
                !["solid", "glass"].includes(glassStyle)) {
                applyGlassStyle(settings.glass_style);
                return;
            }

            const options = document.querySelectorAll(
                'input[name="glass-style"]'
            );

            pendingGlassStyle = { userId, value: glassStyle };
            options.forEach(option => option.disabled = true);
            applyGlassStyle(glassStyle);

            try {

                const saved = await saveOperation(
                    async id => {
                        await result(
                            supabase
                                .from("user_settings")
                                .upsert(
                                    { user_id: id, glass_style: glassStyle },
                                    { onConflict: "user_id" }
                                )
                        );
                    },
                    "Oberflächendesign gespeichert."
                );

                if (saved && currentUser?.id === userId) {
                    settings.glass_style = glassStyle;
                }

            } finally {
                if (pendingGlassStyle?.userId === userId) pendingGlassStyle = null;
                options.forEach(option => option.disabled = false);
                applyGlassStyle(settings.glass_style);
            }

        });

    });

$("settings-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!currentUser || busy) return;

    const userId = currentUser.id;
    const epoch = accountEpoch;
    const newSettings = {
        hourly_rate: Number($("settings-hourly-rate").value),
        default_break_minutes: Number($("default-break").value),
        work_days: Array.from(document.querySelectorAll('input[name="work-day"]:checked'))
            .map(checkbox => Number(checkbox.value)),
        currency: "EUR"
    };
    if (themeDirty) newSettings.theme = $("theme-selection").value;

    if (!Number.isFinite(newSettings.hourly_rate) || newSettings.hourly_rate < 0 ||
        !Number.isInteger(newSettings.default_break_minutes) || newSettings.default_break_minutes < 0) {
        showMessage("Bitte gültige Einstellungen eingeben.", "error");
        return;
    }

    const controls = Array.from(event.currentTarget.elements);
    controls.forEach(control => control.disabled = true);
    try {
        const saved = await saveOperation(async id => {
            await updateUserSettings(id, newSettings);
            if (isActiveAccount(userId, epoch)) settings = { ...settings, ...newSettings };
        }, "Einstellungen gespeichert.");

        if (!saved || !isActiveAccount(userId, epoch)) return;
        settingsDirty = false;
        themeDirty = false;
        renderAll();

        if (!$("entry-id").value && !entryFormHasChanges()) {
            $("entry-hourly-rate").value = settings.hourly_rate;
            $("break-minutes").value = settings.default_break_minutes;
            updateCalculationPreview();
            entryFormBaseline = entryFormSnapshot();
        }
    } finally {
        controls.forEach(control => control.disabled = false);
    }
});


// ==========================================
// 14. DATEIEN HERUNTERLADEN
// ==========================================

function downloadFile(content, filename, type) {

    const blob = new Blob(
        [content],
        { type }
    );

    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");

    link.href = url;
    link.download = filename;

    document.body.append(link);

    link.click();
    link.remove();

    setTimeout(() => {

        URL.revokeObjectURL(url);

    }, 10000);

}


// ==========================================
// 15. CSV-EXPORT
// ==========================================

function csvCell(value) {

    let text = String(value ?? "");

    // Schutz vor Tabellenkalkulationsformeln.

    if (/^[\s]*[=+\-@]/.test(text)) {

        text = "'" + text;

    }

    return '"' +
        text.replace(/"/g, '""') +
        '"';

}

$("export-csv").addEventListener(
    "click",
    () => {

        const rows = [[

            "Datum",
            "Arbeitsbeginn",
            "Arbeitsende",
            "Pause in Minuten",
            "Arbeitsstunden",
            "Stundenlohn",
            "Bruttolohn",
            "Notizen"

        ]];

        entries.forEach(entry => {

            rows.push([

                formatDate(entry.work_date),

                entry.start_time.replace("T", " "),

                entry.end_time.replace("T", " "),

                entry.break_minutes,

                (calculateMinutes(entry) / 60)
                    .toFixed(4)
                    .replace(".", ","),

                Number(entry.hourly_rate)
                    .toFixed(2)
                    .replace(".", ","),

                calculateSalary(entry)
                    .toFixed(2)
                    .replace(".", ","),

                entry.notes || ""

            ]);

        });

        const content = "\uFEFF" + rows.map(

            row => row.map(csvCell).join(";")

        ).join("\r\n");

        downloadFile(

            content,

            `Arbeitszeiten_${dateString(new Date())}.csv`,

            "text/csv;charset=utf-8"

        );

        showMessage("CSV-Export erstellt.");

    }
);


// ==========================================
// 16. PDF-EXPORT / DRUCKANSICHT
// ==========================================

$("export-pdf").addEventListener(
    "click",
    () => {

        const year = dashboardMonth.getFullYear();
        const month = dashboardMonth.getMonth() + 1;

        const list = getMonthEntries(year, month)
            .sort((a, b) =>

                a.start_time.localeCompare(b.start_time)

            );

        const totals = summarize(list);

        const printWindow = window.open(
            "",
            "_blank"
        );

        if (!printWindow) {

            showMessage(
                "Bitte Pop-ups für die Druckansicht erlauben.",
                "error"
            );

            return;

        }

        const doc = printWindow.document;

        doc.documentElement.lang = "de";

        doc.title =
            "Arbeitszeitnachweis – " +
            monthTitle(dashboardMonth);

        const style = doc.createElement("style");

        style.textContent = `
            body {
                font-family: Arial, sans-serif;
                padding: 25px;
                color: #111;
                background: white;
                font-size: 12px;
            }

            h1 {
                font-size: 25px;
                margin-bottom: 5px;
            }

            table {
                width: 100%;
                border-collapse: collapse;
                margin-top: 25px;
            }

            th, td {
                padding: 10px 6px;
                border-bottom: 1px solid #ddd;
                text-align: left;
            }

            th {
                background: #eee;
            }

            tr {
                break-inside: avoid;
            }

            .summary {
                margin-top: 25px;
                line-height: 1.8;
                font-size: 14px;
            }

            @page {
                size: A4;
                margin: 15mm;
            }

            @media print {
                body {
                    padding: 0;
                }

                button {
                    display: none;
                }
            }
        `;

        doc.head.append(style);

        doc.body.replaceChildren();

        function add(tag, text, parent = doc.body) {

            const element = doc.createElement(tag);

            element.textContent = text;

            parent.append(element);

            return element;

        }

        add("h1", "Arbeitszeitnachweis");

        add("p", monthTitle(dashboardMonth));

        const table = add("table", "");

        const head = add("thead", "", table);
        const header = add("tr", "", head);

        [
            "Datum",
            "Beginn",
            "Ende",
            "Pause",
            "Arbeitszeit",
            "Bruttolohn"
        ].forEach(text => {

            add("th", text, header);

        });

        const tbody = add("tbody", "", table);

        list.forEach(entry => {

            const row = add("tr", "", tbody);

            const overnight =
                entry.start_time.slice(0, 10) !==
                entry.end_time.slice(0, 10);

            [

                formatDate(entry.work_date),

                entry.start_time.slice(11, 16),

                entry.end_time.slice(11, 16) +
                    (overnight ? " (+1)" : ""),

                `${entry.break_minutes} Min.`,

                formatHours(calculateMinutes(entry)),

                formatMoney(calculateSalary(entry))

            ].forEach(text => {

                add("td", text, row);

            });

        });

        const summary = add("div", "");

        summary.className = "summary";

        add(
            "p",
            `Arbeitstage: ${totals.days}`,
            summary
        );

        add(
            "p",
            `Arbeitszeit: ${formatHours(totals.minutes)}`,
            summary
        );

        add(
            "strong",
            `Gesamtbruttolohn: ${formatMoney(totals.salary)}`,
            summary
        );

        const printButton = add(
            "button",
            "Drucken / Als PDF speichern"
        );

        printButton.addEventListener(
            "click",
            () => printWindow.print()
        );

        printWindow.focus();
        printWindow.print();

    }
);


// ==========================================
// 17. DATENSICHERUNG
// ==========================================

$("export-backup").addEventListener(
    "click",
    async () => {

        if (!currentUser) return;
        const userId = currentUser.id;
        const epoch = accountEpoch;

        const synchronized = await refreshData();

        if (!isActiveAccount(userId, epoch)) return;
        if (!synchronized) {

            showMessage(
                "Datensicherung abgebrochen. " +
                "Bitte zuerst die Daten synchronisieren.",
                "error"
            );

            return;

        }

        const backup = {

            version: 1,

            exported_at: new Date().toISOString(),

            user_id: currentUser.id,

            // Profilbild-Datei und Zugangsdaten sind nicht Teil des JSON-Backups.
            settings: Object.fromEntries(Object.entries(settings)
                .filter(([key]) => key !== "avatar_path")),

            entries,

            payments

        };

        downloadFile(

            JSON.stringify(backup, null, 2),

            `Arbeitszeit_Backup_${dateString(new Date())}.json`,

            "application/json"

        );

        showMessage("Datensicherung erstellt.");

    }
);

$("import-backup").addEventListener(
    "click",
    () => $("backup-file").click()
);

$("backup-file").addEventListener(
    "change",
    async event => {

        const file = event.target.files[0];

        if (!file || !currentUser) return;
        const userId = currentUser.id;
        const epoch = accountEpoch;

        try {

            const backup = JSON.parse(
                await file.text()
            );

            if (!isActiveAccount(userId, epoch)) return;
            if (

                backup.version !== 1 ||

                backup.user_id !== currentUser.id ||

                !Array.isArray(backup.entries) ||

                !Array.isArray(backup.payments) ||

                !backup.settings

            ) {

                throw new AppError(
                    "Diese Datensicherung ist ungültig " +
                    "oder gehört zu einem anderen Benutzerkonto."
                );

            }

                const confirmed = await askConfirm(
                "Datensicherung wiederherstellen?",

                `${backup.entries.length} Arbeitszeiten\n` +
                `${backup.payments.length} Auszahlungen\n\n` +

                "Fehlende Einträge werden ergänzt. " +
                "Vorhandene Einträge und Einstellungen bleiben erhalten. " +
                "Arbeitszeiten im Papierkorb werden übersprungen.",

                "Wiederherstellen",
                "warning",
                "restore"
            );

            if (!confirmed || !isActiveAccount(userId, epoch) || normalAuthBlocked) return;

            await saveOperation(

                async userId => {

                    const deletedIds = new Set((await loadAll("work_entries_trash", userId))
                        .map(entry => entry.id));
                    if (!isActiveAccount(userId, epoch) || normalAuthBlocked) {
                        throw new AppError("Bitte bestätige zuerst deine Anmeldung erneut.");
                    }
                    const restoredEntries =
                        backup.entries.filter(entry => !deletedIds.has(entry.id)).map(entry => ({

                            id: entry.id,

                            user_id: userId,

                            work_date: entry.work_date,

                            start_time: entry.start_time,

                            end_time: entry.end_time,

                            break_minutes: entry.break_minutes,

                            hourly_rate: entry.hourly_rate,

                            notes: entry.notes

                        }));

                    const restoredPayments =
                        backup.payments.map(payment => ({

                            id: payment.id,

                            user_id: userId,

                            year: payment.year,

                            month: payment.month,

                            amount: payment.amount,

                            paid: payment.paid,

                            payment_date: payment.payment_date,

                            notes: payment.notes

                        }));

                    try {

                        if (restoredEntries.length) {

                            await result(

                                supabase
                                    .from("work_entries")
                                    .upsert(restoredEntries, {

                                        onConflict: "id",

                                        ignoreDuplicates: true

                                    })

                            );

                        }

                        if (restoredPayments.length) {

                            await result(

                                supabase
                                    .from("payments")
                                    .upsert(restoredPayments, {

                                        onConflict:
                                            "user_id,year,month",

                                        ignoreDuplicates: true

                                    })

                            );

                        }

                        await result(

                            supabase
                                .from("user_settings")
                                .upsert({

                                    user_id: userId,

                                    hourly_rate:
                                        backup.settings.hourly_rate,

                                    currency: "EUR",

                                    work_days:
                                        backup.settings.work_days,

                                    default_break_minutes:
                                        backup.settings.default_break_minutes,

                                    theme: backup.settings.theme,

                                    glass_style:
                                        backup.settings.glass_style === "glass"
                                            ? "glass"
                                            : "solid",
                                    glass_intensity: normalizeGlassIntensity(backup.settings.glass_intensity),
                                    accent_color: normalizeAccentColor(backup.settings.accent_color),
                                    first_name: normalizeProfileName(backup.settings.first_name),
                                    last_name: normalizeProfileName(backup.settings.last_name)

                                }, {

                                    onConflict: "user_id",

                                    ignoreDuplicates: true

                                })

                        );

                    } catch (error) {

                        throw new AppError(

                            "Wiederherstellung möglicherweise " +

                            "nur teilweise abgeschlossen: " +

                            errorText(error, "Bitte prüfe die vorhandenen Daten und versuche es erneut.")

                        );

                    }

                },

                "Datensicherung importiert."

            );

            await refreshData();

        } catch (error) {

            showMessage(errorText(error, "Datensicherung konnte nicht verarbeitet werden.", "backup"), "error");

        } finally {

            event.target.value = "";

        }

    }
);


// ==========================================
// 18. GESAMTE OBERFLÄCHE AKTUALISIEREN
// ==========================================

function renderAll() {

    renderDashboard();

    renderEntries();

    renderCalendar();

    renderStatistics();

    renderSettings();

    renderAccountProfile();
    renderTrash();

}


// ==========================================
// 19. SERVICE WORKER
// ==========================================

if ("serviceWorker" in navigator) {

    window.addEventListener(
        "load",
        () => {

            navigator.serviceWorker
                .register("./sw.js")
                .catch(error => {

                    console.warn(
                        "Service Worker:",
                        error.message
                    );

                });

        }
    );

}


// ==========================================
// 20. GLASINTENSITÄT
// ==========================================

function normalizeGlassIntensity(value) {
    if (value === null || value === undefined || value === "") return 50;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 50;
}

function applyGlassIntensity(value) {
    const intensity = normalizeGlassIntensity(value);
    document.documentElement.style.setProperty("--glass-level", String(intensity / 100));
    $("glass-intensity").value = String(intensity);
    $("glass-intensity-value").textContent = `${intensity} %`;
    updateGlassIntensityAvailability();
}

function updateGlassIntensityAvailability() {
    $("glass-intensity").disabled = !currentUser ||
        document.documentElement.dataset.glassStyle !== "glass" ||
        Boolean(pendingGlassStyle) || Boolean(pendingGlassIntensity?.saving) ||
        matchMedia("(prefers-reduced-transparency: reduce)").matches ||
        !CSS.supports("color", "color-mix(in srgb, white, transparent)");
}

matchMedia("(prefers-reduced-transparency: reduce)")
    .addEventListener("change", updateGlassIntensityAvailability);

$("glass-intensity").addEventListener("input", event => {
    if (!currentUser) return;
    const value = normalizeGlassIntensity(event.currentTarget.value);
    pendingGlassIntensity = { userId: currentUser.id, value, saving: false };
    applyGlassIntensity(value);
});

$("glass-intensity").addEventListener("change", async event => {
    const userId = currentUser?.id;
    const epoch = accountEpoch;
    const value = normalizeGlassIntensity(event.currentTarget.value);
    if (!userId || pendingGlassIntensity?.saving) return;
    if (busy || value === normalizeGlassIntensity(settings.glass_intensity)) {
        pendingGlassIntensity = null;
        applyGlassIntensity(settings.glass_intensity);
        if (busy) showMessage("Bitte den laufenden Vorgang abschließen und erneut versuchen.", "error");
        return;
    }
    const pending = { userId, value, saving: true };
    pendingGlassIntensity = pending;
    applyGlassIntensity(value);
    try {
        const saved = await saveOperation(id => updateUserSettings(id, { glass_intensity: value }),
            "Glasintensität gespeichert.");
        if (saved && isActiveAccount(userId, epoch)) settings.glass_intensity = value;
    } finally {
        if (pendingGlassIntensity === pending) pendingGlassIntensity = null;
        if (isActiveAccount(userId, epoch)) applyGlassIntensity(settings.glass_intensity);
    }
});

async function updateUserSettings(userId, fields) {
    await result(supabase.from("user_settings").upsert(
        { user_id: userId, ...fields }, { onConflict: "user_id", defaultToNull: false }
    ));
}

// ==========================================
// 21. BENUTZERKONTO UND SICHERHEIT
// ==========================================

function accountMessage(id, text = "", type = "success") {
    const element = $(id);
    element.textContent = text;
    element.className = type;
    element.hidden = !text;
}

function normalizeProfileName(value) {
    return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

function ownedAvatarPath(path, userId) {
    return typeof path === "string" && Boolean(userId) &&
        path.startsWith(`${userId}/`) && /^[^/]+\/[a-zA-Z0-9_-]+\.jpg$/.test(path);
}

function clearAvatar() {
    avatarRequest = null;
    avatarLoadedPath = null;
    $("account-avatar-image").hidden = true;
    $("account-avatar-image").removeAttribute("src");
    $("account-initials").hidden = false;
    if (avatarObjectUrl) URL.revokeObjectURL(avatarObjectUrl);
    avatarObjectUrl = null;
}

function resetAccountUI() {
    closeAvatarDialog();

    avatarSelection = null;

    clearAvatar();

    updateAvatarControls();
    profileDirty = false;
    passkeyListRequest = null;
    for (const id of ["profile-form", "password-form"]) $(id).reset();
    for (const id of ["profile-details", "passkey-details", "password-details"]) $(id).open = false;
    for (const id of ["profile-message", "passkey-message", "password-message"]) accountMessage(id);
    $("passkey-list").replaceChildren();
    resetMfaSettings();
    $("avatar-file").value = "";
    $("avatar-remove-button").hidden = true;
    $("account-name").textContent = "Name noch nicht hinterlegt";
    $("account-initials").textContent = "?";
    $("passkey-register-button").disabled = !supportsPasskeys() || !currentUser;
}

function renderAccountProfile() {
    const first = normalizeProfileName(settings.first_name);
    const last = normalizeProfileName(settings.last_name);
    const name = [first, last].filter(Boolean).join(" ");
    $("account-name").textContent = name || "Name noch nicht hinterlegt";
    $("account-email").textContent = currentUser?.email || "";
    $("account-initials").textContent = ([first, last].filter(Boolean)
        .map(part => Array.from(part)[0]).join("") ||
        Array.from(currentUser?.email || "?")[0]).toUpperCase();
    if (!profileDirty) {
        $("profile-first-name").value = first;
        $("profile-last-name").value = last;
    }
    const userId = currentUser?.id;
    const path = ownedAvatarPath(settings.avatar_path, userId) ? settings.avatar_path : null;
    $("avatar-remove-button").hidden = !path;

    $("avatar-upload-button").textContent = path
        ? "Profilbild ändern"
        : "Profilbild hinzufügen";

    updateAvatarControls();
    if (!path) {
        clearAvatar();
    } else if (avatarLoadedPath !== path && avatarRequest?.path !== path) {
        loadAvatar(path, userId, accountEpoch);
    }
}

async function loadAvatar(path, userId, epoch) {
    clearAvatar();
    const request = { path, userId, epoch };
    avatarRequest = request;
    try {
        const blob = await result(supabase.storage.from("avatars").download(path));
        if (avatarRequest !== request || !isActiveAccount(userId, epoch) || settings.avatar_path !== path) return;
        avatarObjectUrl = URL.createObjectURL(blob);
        avatarLoadedPath = path;
        $("account-avatar-image").src = avatarObjectUrl;
        $("account-avatar-image").hidden = false;
        $("account-initials").hidden = true;
    } catch (error) {
        if (avatarRequest === request && isActiveAccount(userId, epoch)) {
            accountMessage("profile-message", "Profilbild konnte nicht geladen werden. " + errorText(error, "Bitte versuche es erneut."), "error");
        }
    } finally {
        if (avatarRequest === request) avatarRequest = null;
    }
}

$("account-avatar-image").addEventListener("error", () => {
    clearAvatar();
});

$("profile-form").addEventListener("input", () => { profileDirty = true; });

$("profile-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!currentUser || busy) return;
    const userId = currentUser.id;
    const epoch = accountEpoch;
    const first_name = normalizeProfileName($("profile-first-name").value);
    const last_name = normalizeProfileName($("profile-last-name").value);
    if (!first_name || !last_name) {
        accountMessage("profile-message", "Bitte Vor- und Nachnamen eingeben.", "error");
        return;
    }
    const form = event.currentTarget;
    const controls = Array.from(form.elements);
    controls.forEach(control => control.disabled = true);
    accountMessage("profile-message");
    try {
        const saved = await saveOperation(id => updateUserSettings(id, { first_name, last_name }), "Profil gespeichert.");
        if (!isActiveAccount(userId, epoch)) return;
        if (saved) {
            settings = { ...settings, first_name, last_name };
            profileDirty = false;
            renderAccountProfile();
            $("profile-details").open = false;
            accountMessage("profile-message", "Profil gespeichert.");
        } else {
            accountMessage("profile-message", "Profil konnte nicht gespeichert werden.", "error");
        }
    } finally {
        controls.forEach(control => control.disabled = false);
    }
});

async function resizeAvatar(file) {
    if (file.size > 25 * 1024 * 1024) throw new AppError("Bitte ein Bild unter 25 MB auswählen.");
    if (file.type && !file.type.startsWith("image/")) throw new AppError("Bitte eine Bilddatei auswählen.");
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new AppError("Bildformat nicht lesbar. Bitte JPEG, PNG oder WebP verwenden."));
            image.src = url;
        });
        const size = Math.min(image.naturalWidth, image.naturalHeight);
        if (!size) throw new AppError("Ungültige Bilddatei.");
        const dimension = Math.min(size, 512);
        const canvas = document.createElement("canvas");
        canvas.width = dimension;
        canvas.height = dimension;
        const context = canvas.getContext("2d");
        if (!context) throw new AppError("Bildverarbeitung nicht verfügbar.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, dimension, dimension);
        context.drawImage(image, (image.naturalWidth - size) / 2,
            (image.naturalHeight - size) / 2, size, size, 0, 0, dimension, dimension);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
        if (!blob || blob.type !== "image/jpeg" || blob.size > 2 * 1024 * 1024) {
            throw new AppError("Profilbild konnte nicht verkleinert werden.");
        }
        return blob;
    } finally {
        URL.revokeObjectURL(url);
    }
}

function closeAvatarDialog() {
    const dialog = $("avatar-dialog");
    if (dialog.open) dialog.close();
}

function canEditAvatar() {
    return Boolean(currentUser) && !normalAuthBlocked && !busy &&
        !avatarBusy && !passkeyBusy && !passwordBusy && !mfaManageBusy &&
        !$("account").hidden;
}

function updateAvatarControls() {
    const disabled = !currentUser || normalAuthBlocked || avatarBusy;

    for (const id of ["avatar-edit-button", "avatar-upload-button", "avatar-remove-button"]) {
        $(id).disabled = disabled;
    }
}

$("avatar-edit-button").addEventListener("click", () => {
    if (!canEditAvatar()) return;

    const dialog = $("avatar-dialog");

    if (!dialog.open) dialog.showModal();
});

$("avatar-dialog-cancel").addEventListener("click", closeAvatarDialog);

$("avatar-upload-button").addEventListener("click", () => {
    if (!canEditAvatar() || !$("avatar-dialog").open) return;

    avatarSelection = {
        userId: currentUser.id,
        epoch: accountEpoch
    };

    closeAvatarDialog();

    $("avatar-file").click();
});

async function changeAvatar(file) {
    if (!canEditAvatar()) return;

    const userId = currentUser.id;
    const epoch = accountEpoch;

    avatarBusy = true;
    updateAvatarControls();

    accountMessage(
        "profile-message",
        file ? "Profilbild wird hochgeladen ..." : "Profilbild wird entfernt ..."
    );

    let newPath = null;
    let cleanupFailed = false;

    try {
        const saved = await saveOperation(async id => {
            const oldPath = settings.avatar_path;

            if (file) {
                const blob = await resizeAvatar(file);

                if (!isActiveAccount(id, epoch) || normalAuthBlocked) {
                    throw new AppError("Bitte bestätige zuerst deine Anmeldung erneut.");
                }

                newPath = `${id}/${crypto.randomUUID()}.jpg`;

                await result(supabase.storage.from("avatars").upload(newPath, blob, {
                    contentType: "image/jpeg",
                    upsert: false,
                    cacheControl: "0"
                }));
            }

            if (!isActiveAccount(id, epoch) || normalAuthBlocked) {
                throw new AppError("Bitte bestätige zuerst deine Anmeldung erneut.");
            }

            // Erst den neuen Pfad speichern, danach das alte Objekt löschen.
            await updateUserSettings(id, { avatar_path: newPath });

            if (isActiveAccount(id, epoch) && ownedAvatarPath(oldPath, id) && oldPath !== newPath) {
                try {
                    await result(supabase.storage.from("avatars").remove([oldPath]));
                } catch {
                    cleanupFailed = true;
                }
            }

        }, file ? "Profilbild gespeichert." : "Profilbild entfernt.");

        if (!isActiveAccount(userId, epoch)) return;

        if (saved) {
            settings.avatar_path = newPath;

            renderAccountProfile();

            accountMessage(
                "profile-message",
                cleanupFailed
                    ? "Profil aktualisiert. Die alte Datei konnte nicht gelöscht werden."
                    : file
                        ? "Profilbild gespeichert."
                        : "Profilbild entfernt.",
                cleanupFailed ? "error" : "success"
            );
        } else {
            accountMessage(
                "profile-message",
                "Profilbild konnte nicht aktualisiert werden.",
                "error"
            );
        }

    } finally {
        avatarBusy = false;
        updateAvatarControls();
    }
}

$("avatar-file").addEventListener("change", async event => {
    const file = event.currentTarget.files[0];
    const selection = avatarSelection;

    avatarSelection = null;
    event.currentTarget.value = "";

    if (file && selection && isActiveAccount(selection.userId, selection.epoch)) {
        await changeAvatar(file);
    }
});

$("avatar-file").addEventListener("cancel", () => {
    avatarSelection = null;
});

$("avatar-remove-button").addEventListener("click", async () => {
    if (!canEditAvatar() || !$("avatar-dialog").open ||
        !ownedAvatarPath(settings.avatar_path, currentUser.id)) return;

        const userId = currentUser.id;
    const epoch = accountEpoch;
    const path = settings.avatar_path;

    closeAvatarDialog();

    if (!await askConfirm(
        "Profilbild entfernen?",
        "Dein Profilbild wird entfernt und durch deine Initialen ersetzt.",
        "Profilbild entfernen",
        "danger",
        "trash"
    )) return;

    if (!isActiveAccount(userId, epoch) || !canEditAvatar() || settings.avatar_path !== path) return;

    await changeAvatar(null);
});

// PASSKEYS

async function loadPasskeys() {
    const userId = currentUser?.id;
    const epoch = accountEpoch;
    if (!userId || typeof supabase.auth.passkey?.list !== "function") return;
    const request = { userId, epoch };
    passkeyListRequest = request;
    try {
        const keys = await result(supabase.auth.passkey.list());
        if (passkeyListRequest !== request || !isActiveAccount(userId, epoch)) return;
        const list = $("passkey-list");
        list.replaceChildren();
        if (!keys?.length) {
            list.append(node("p", "entry-meta", "Noch keine Passkeys eingerichtet."));
            return;
        }
        for (const key of keys) {
            const item = node("div", "passkey-item");
            const info = node("div");
            info.append(node("strong", "", key.friendly_name || "Passkey"));
            if (key.created_at) info.append(node("p", "entry-meta", "Erstellt: " +
                new Date(key.created_at).toLocaleDateString("de-DE")));
                        item.append(info, actionButton("Umbenennen", "button secondary", async () => {

                if (!isActiveAccount(userId, epoch) || passkeyBusy || busy || passwordBusy || mfaManageBusy) return;

                const name = await askText(
                    "Passkey umbenennen",
                    "Name des Passkeys",
                    key.friendly_name || "Passkey"
                );

                if (name && isActiveAccount(userId, epoch) && !normalAuthBlocked) {
                    runPasskeyAction(() =>
                        supabase.auth.passkey.update({
                            passkeyId: key.id,
                            friendlyName: name
                        }),
                        "Passkey umbenannt."
                    );
                }

            }), actionButton("Entfernen", "button danger", async () => {

                if (!isActiveAccount(userId, epoch) || passkeyBusy || busy || passwordBusy || mfaManageBusy) return;

                if (await askConfirm(
                    "Passkey entfernen?",
                    "Die Passwortanmeldung bleibt möglich.",
                    "Entfernen",
                    "danger",
                    "shield"
                ) && isActiveAccount(userId, epoch) && !normalAuthBlocked) {

                    runPasskeyAction(() =>
                        supabase.auth.passkey.delete({
                            passkeyId: key.id
                        }),
                        "Passkey entfernt."
                    );

                }

            }));
            list.append(item);
        }
    } catch (error) {
        if (passkeyListRequest === request && isActiveAccount(userId, epoch)) {
            accountMessage("passkey-message", "Passkeys konnten nicht geladen werden. " + errorText(error, "Bitte versuche es erneut."), "error");
        }
    } finally {
        if (passkeyListRequest === request) passkeyListRequest = null;
    }
}

async function runPasskeyAction(operation, message) {
    if (!currentUser || passkeyBusy || passwordBusy || busy || mfaManageBusy || normalAuthBlocked) return;
    const userId = currentUser.id;
    const epoch = accountEpoch;
    passkeyBusy = true;
    $("passkey-register-button").disabled = true;
    accountMessage("passkey-message");
    try {
        await result(operation());
        if (!isActiveAccount(userId, epoch)) return;
        accountMessage("passkey-message", message);
        await loadPasskeys();
    } catch (error) {
        if (isActiveAccount(userId, epoch)) accountMessage("passkey-message", errorText(error, "Passkey-Vorgang fehlgeschlagen. Bitte versuche es erneut."), "error");
    } finally {
        passkeyBusy = false;
        $("passkey-register-button").disabled = !currentUser || !supportsPasskeys();
    }
}

$("passkey-details").addEventListener("toggle", () => {
    if ($("passkey-details").open && currentUser) {
        if (!supportsPasskeys()) accountMessage("passkey-message", "Passkey-Anmeldung wird auf diesem Gerät oder Browser möglicherweise nicht unterstützt.", "error");
        loadPasskeys();
    }
});

$("passkey-register-button").addEventListener("click", () => {
    if (!supportsPasskeys()) return;
    runPasskeyAction(() => supabase.auth.registerPasskey(), "Passkey eingerichtet.");
});

// PASSWORT ÄNDERN

$("password-form").noValidate = true;

$("password-form").addEventListener("input", () => {
    accountMessage("password-message");
});

$("password-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!currentUser || passwordBusy || passkeyBusy || busy || mfaManageBusy || normalAuthBlocked) return;
    accountMessage("password-message");
    const userId = currentUser.id;
    const epoch = accountEpoch;
    const currentPassword = $("current-password").value;
    const password = $("new-password").value;
    const confirmation = $("confirm-password").value;
    if (!currentPassword) {
        accountMessage("password-message", "Bitte dein aktuelles Passwort eingeben.", "error");
        return;
    }
    
    const validationError = newPasswordValidationError(password, confirmation);
    if (validationError) {
        accountMessage("password-message", validationError, "error");
        return;
    }
    if (password === currentPassword) {
        accountMessage("password-message", "Das neue Passwort muss sich vom bisherigen Passwort unterscheiden.", "error");
        return;
    }
    const form = event.currentTarget;
    const controls = Array.from(form.elements);
    passwordBusy = true;
    controls.forEach(control => control.disabled = true);
    accountMessage("password-message");
    try {
        await result(supabase.auth.updateUser({ password, current_password: currentPassword }));
        if (isActiveAccount(userId, epoch)) {
            form.reset();
            accountMessage("password-message", "Passwort erfolgreich geändert.");
        }
    } catch (error) {
        if (isActiveAccount(userId, epoch)) accountMessage("password-message", errorText(error, "Passwortänderung fehlgeschlagen. Bitte versuche es erneut.", "password"), "error");
    } finally {
        passwordBusy = false;
        controls.forEach(control => control.disabled = false);
    }
});


// ==========================================
// 22. PASSWORT SICHTBARKEIT
// ==========================================

function setPasswordVisibility(input, button, visible) {
    input.type = visible ? "text" : "password";
    button.setAttribute("aria-pressed", String(visible));
    button.title = visible ? "Passwort ausblenden" : "Passwort anzeigen";
    button.querySelector(".password-eye-slash")
        .toggleAttribute("hidden", !visible);
}

function hidePasswordFields(container = document) {
    container.querySelectorAll(".password-field").forEach(wrapper => {
        const input = wrapper.querySelector("input");
        const button = wrapper.querySelector(".password-toggle");
        if (input && button) setPasswordVisibility(input, button, false);
    });
}

function initPasswordVisibility() {
    const fields = [
        ["login-password", "Passwort"],
        ["current-password", "Aktuelles Passwort"],
        ["new-password", "Neues Passwort"],
        ["confirm-password", "Passwortwiederholung"],
        ["recovery-new-password", "Neues Passwort"],
        ["recovery-confirm-password", "Passwortwiederholung"],
        ["invite-password", "Persönliches Passwort"],
        ["invite-confirm-password", "Passwortwiederholung"]
    ];

    for (const [id, label] of fields) {
        const input = $(id);
        if (!input || input.closest(".password-field")) continue;

        const wrapper = node("div", "password-field");
        const button = node("button", "password-toggle");
        button.type = "button";
        button.setAttribute("aria-controls", id);
        button.setAttribute("aria-label", `${label} anzeigen`);

        input.spellcheck = false;
        input.setAttribute("autocapitalize", "off");
        input.setAttribute("autocorrect", "off");

        button.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" stroke-width="1.8"
                 stroke-linecap="round" stroke-linejoin="round"
                 aria-hidden="true" focusable="false">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/>
                <circle cx="12" cy="12" r="3"/>
                <path class="password-eye-slash" d="M3 3l18 18" hidden/>
            </svg>`;

        input.before(wrapper);
        wrapper.append(input, button);
        setPasswordVisibility(input, button, false);

        button.addEventListener("click", () => {
            if (input.disabled) return;
            setPasswordVisibility(input, button, input.type === "password");
        });
    }

        for (const id of ["login-form", "password-form", "recovery-reset-form", "invite-setup-form"]) {
           const form = $(id);
           if (!form) continue;
        form.addEventListener("click", event => {
            if (event.target.closest('button[type="submit"]')) {
                hidePasswordFields(form);
            }
        }, true);
        form.addEventListener("invalid", () => hidePasswordFields(form), true);
        form.addEventListener("submit", () => hidePasswordFields(form), true);
        form.addEventListener("reset", () => hidePasswordFields(form), true);
    }

    $("password-details").addEventListener("toggle", () => {
        if (!$("password-details").open) hidePasswordFields($("password-form"));
    });

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) hidePasswordFields();
    });
    window.addEventListener("pagehide", () => hidePasswordFields());
}

initPasswordVisibility();

// ==========================================
// 23. PASSWORT-WIEDERHERSTELLUNG
// ==========================================

let recoveryBusy = false;
let recoveryUserId = null;
let recoveryFinished = false;

function showAuthView(view) {
    hidePasswordFields($("login-screen"));
    $("login-form").hidden = view !== "login";
    $("recovery-request-form").hidden = view !== "request";
    $("recovery-reset-form").hidden = view !== "reset";
    if ($("invite-accept-form")) $("invite-accept-form").hidden = view !== "invite-accept";
    if ($("invite-setup-form")) $("invite-setup-form").hidden = view !== "invite-setup";
    if ($("mfa-code-form")) $("mfa-code-form").hidden = view !== "mfa";
    if ($("mfa-retry-form")) $("mfa-retry-form").hidden = view !== "mfa-retry";
    $("login-description").textContent = "Deine persönliche Arbeitszeiterfassung";
}

function recoveryMessage(id, text = "", type = "success") {
    const element = $(id);
    element.textContent = text;
    element.className = `auth-message ${type}`;
    element.hidden = !text;
}

function setRecoveryBusy(value) {
    recoveryBusy = value;
    for (const id of ["recovery-request-form", "recovery-reset-form"]) {
        Array.from($(id).elements).forEach(control => control.disabled = value);
    }
    
    $("recovery-reset-submit").disabled = value || !recoveryUserId || recoveryFinished;
    $("recovery-password-requirements").hidden = !recoveryUserId || recoveryFinished;
    for (const control of $("recovery-reset-form").querySelectorAll("input, .password-toggle")) {
        control.disabled = value || !recoveryUserId || recoveryFinished;
    }
    $("recovery-request-submit").textContent = value ? "Bitte warten ..." : "Wiederherstellungslink anfordern";
    $("recovery-reset-submit").textContent = value ? "Bitte warten ..." : "Neues Passwort speichern";
}

$("forgot-password-button").addEventListener("click", () => {
    if (authLinkRoute || loginBusy || normalAuthChecking || mfaChallenge || recoveryBusy || currentUser) return;
    $("recovery-email").value = $("login-email").value.trim();
    $("login-password").value = "";
    loginMessage("");
    recoveryMessage("recovery-request-message");
    showAuthView("request");
    $("recovery-email").focus();
});

$("recovery-back-button").addEventListener("click", () => {
    if (recoveryBusy || authLinkRoute) return;
    $("login-email").value = $("recovery-email").value.trim();
    $("recovery-request-form").reset();
    recoveryMessage("recovery-request-message");
    showAuthView("login");
    $("login-email").focus();
});

$("recovery-email").addEventListener("input", () => recoveryMessage("recovery-request-message"));
$("recovery-request-form").noValidate = true;
$("recovery-request-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (authLinkRoute || recoveryBusy || loginBusy || normalAuthChecking || mfaChallenge || currentUser || event.currentTarget.hidden) return;
    const input = $("recovery-email");
    input.value = input.value.trim();
    if (!input.value || !input.validity.valid) {
        recoveryMessage("recovery-request-message", "Bitte gib eine gültige E-Mail-Adresse ein.", "error");
        return;
    }
    const neutral = "Falls ein Konto mit dieser E-Mail-Adresse existiert, wurde ein Wiederherstellungslink angefordert. Bitte prüfe auch deinen Spam-Ordner.";
    recoveryMessage("recovery-request-message");
    setRecoveryBusy(true);
    try {
        const redirect = new URL(appUrl);
        redirect.searchParams.set("recovery", "1");
        await result(supabase.auth.resetPasswordForEmail(input.value, { redirectTo: redirect.href }));
        recoveryMessage("recovery-request-message", neutral);
    } catch (error) {
        const code = String(error?.code ?? "");
        if (["user_not_found", "user_banned", "email_not_confirmed", "email_address_not_authorized"].includes(code)) {
            recoveryMessage("recovery-request-message", neutral);
        } else {
            const text = navigator.onLine === false || Number(error?.status) === 429
                ? errorText(error)
                : "Die Anfrage konnte nicht verarbeitet werden. Bitte versuche es später erneut.";
            recoveryMessage("recovery-request-message", text, "error");
        }
    } finally {
        setRecoveryBusy(false);
    }
});

function completeRecoveryAccess(user) {
    recoveryUserId = user.id;
    showAuthView("reset");
    $("login-description").textContent = `Passwort zurücksetzen für ${user.email || "dein Benutzerkonto"}`;
    recoveryMessage("recovery-reset-message");
}

async function startRecovery() {
    showAuthView("reset");
    $("app").hidden = true;
    $("floating-add-button").hidden = true;
    $("login-screen").hidden = false;
    setRecoveryBusy(true);
    recoveryMessage("recovery-reset-message", "Wiederherstellungslink wird geprüft ...");
    const credentials = recoveryCredentials;
    recoveryCredentials = null;
    try {
        if (!credentials) throw new AppError("Dieser Wiederherstellungslink ist ungültig, abgelaufen oder wurde bereits geöffnet. Bitte fordere einen neuen Link an.");
        const data = await result(supabase.auth.setSession(credentials));
        const verified = await result(supabase.auth.getUser());
        if (!data?.session || !verified?.user?.id || verified.user.id !== data.session.user.id) {
            throw new AppError("Der Wiederherstellungslink konnte nicht bestätigt werden.");
        }
        const factors = await getMfaDecision(data.session);
        if (factors) showMfaChallenge("recovery", verified.user, factors);
        else completeRecoveryAccess(verified.user);
    } catch (error) {
        recoveryUserId = null;
        recoveryMessage("recovery-reset-message", error instanceof AppError ? error.message :
            "Der Wiederherstellungslink konnte nicht bestätigt werden. Bitte überprüfe deine Internetverbindung und fordere bei Bedarf einen neuen Link an.", "error");
    } finally {
        setRecoveryBusy(false);
    }
}

$("recovery-reset-form").addEventListener("input", () => {
    if (recoveryUserId && !recoveryFinished) recoveryMessage("recovery-reset-message");
});

$("recovery-reset-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!recoveryRoute || !recoveryUserId || recoveryBusy || recoveryFinished || event.currentTarget.hidden) return;
    const password = $("recovery-new-password").value;
    const confirmation = $("recovery-confirm-password").value;
    const messageId = "recovery-reset-message";
    recoveryMessage(messageId);
    
    const validationError = newPasswordValidationError(password, confirmation);
    if (validationError) {
        recoveryMessage(messageId, validationError, "error");
        return;
    }
    
    setRecoveryBusy(true);
    hidePasswordFields(event.currentTarget);
    try {
        const verified = await result(supabase.auth.getUser());
        if (verified?.user?.id !== recoveryUserId) {
            recoveryUserId = null;
            throw new AppError("Die Wiederherstellungssitzung ist ungültig. Bitte fordere einen neuen Link an.");
        }
        const updated = await result(supabase.auth.updateUser({ password }));
        if (updated?.user?.id !== recoveryUserId) throw new AppError("Die Passwortänderung konnte nicht bestätigt werden.");
        recoveryFinished = true;
        recoveryUserId = null;
        $("recovery-reset-form").reset();
        let logoutFailed = false;
        try {
            await result(supabase.auth.signOut({ scope: "global" }));
        } catch {
            logoutFailed = true;
        }
        for (const element of $("recovery-reset-form").querySelectorAll("label, .password-field, #recovery-password-hint, #recovery-password-requirements, #recovery-reset-submit")) {
            element.hidden = true;
        }
        $("recovery-reset-title").textContent = "Passwort geändert";
        $("recovery-cancel-button").textContent = "Zurück zur Anwendung";
        recoveryMessage(messageId, logoutFailed
            ? "Dein Passwort wurde geändert. Die Abmeldung aller Sitzungen konnte nicht bestätigt werden."
            : "Dein Passwort wurde erfolgreich geändert. Du kannst dich mit deinem neuen Passwort anmelden.", logoutFailed ? "error" : "success");
    } catch (error) {
        const code = String(error?.code ?? "");
        if (["session_expired", "session_not_found", "bad_jwt", "refresh_token_not_found", "current_password_required", "current_password_mismatch"].includes(code) || error?.name === "AuthSessionMissingError") {
            recoveryUserId = null;
            $("recovery-reset-form").reset();
            recoveryMessage(messageId, "Die Wiederherstellungssitzung ist nicht mehr gültig. Bitte fordere einen neuen Link an.", "error");
        } else {
            recoveryMessage(messageId, errorText(error, "Das Passwort konnte nicht zurückgesetzt werden. Bitte versuche es erneut."), "error");
        }
    } finally {
        setRecoveryBusy(false);
    }
});

$("recovery-cancel-button").addEventListener("click", async () => {
    if (!recoveryRoute || recoveryBusy) return;
        const userId = recoveryUserId;

    if (!recoveryFinished && recoveryUserId && !await askConfirm(
        "Passwort-Wiederherstellung abbrechen?",
        "Möchtest du die Passwort-Wiederherstellung wirklich abbrechen?",
        "Wiederherstellung abbrechen"
    )) return;

    if (recoveryBusy || recoveryUserId !== userId) return;
    setRecoveryBusy(true);
    $("recovery-reset-form").reset();
    try {
        if (!recoveryFinished) await result(supabase.auth.signOut({ scope: "local" }));
    } catch {
        // Beim Verlassen wird die ausschließlich temporäre Sitzung verworfen.
    } finally {
        recoveryUserId = null;
        window.location.replace(appUrl.href);
    }
});

// ==========================================
// 23A. EINLADUNG UND KONTOEINRICHTUNG
// ==========================================

let inviteBusy = false;
let inviteUserId = null;
let inviteFinished = false;

function setInviteBusy(value) {
    inviteBusy = value;
    for (const id of ["invite-accept-form", "invite-setup-form"]) {
        Array.from($(id).elements).forEach(control => control.disabled = value);
    }
    $("invite-accept-submit").disabled = value || !inviteTokenHash;
    $("invite-setup-submit").disabled = value || !inviteUserId || inviteFinished;
    for (const control of $("invite-setup-form").querySelectorAll("input, .password-toggle")) {
        control.disabled = value || !inviteUserId || inviteFinished;
    }
}

function startInvitation() {
    if (!$("invite-accept-form") || !$("invite-setup-form")) {
        showAuthView("reset");
        recoveryMessage("recovery-reset-message", "Bitte aktualisiere die Anwendung und öffne den Einladungslink erneut.", "error");
        return;
    }
    showAuthView("invite-accept");
    $("app").hidden = true;
    $("floating-add-button").hidden = true;
    $("login-screen").hidden = false;
    setInviteBusy(false);
    if (!inviteTokenHash) {
        recoveryMessage("invite-accept-message", "Diese Einladung ist ungültig oder wurde bereits geöffnet. Bitte öffne den ursprünglichen Einladungslink erneut oder wende dich an den Administrator.", "error");
    }
}

$("invite-accept-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!inviteRoute || inviteBusy || !inviteTokenHash || event.currentTarget.hidden) return;
    if (!navigator.onLine) {
        recoveryMessage("invite-accept-message", "Bitte überprüfe deine Internetverbindung.", "error");
        return;
    }
    setInviteBusy(true);
    recoveryMessage("invite-accept-message", "Einladung wird geprüft ...");
    try {
        const data = await result(supabase.auth.verifyOtp({
            token_hash: inviteTokenHash,
            type: "invite"
        }));
        inviteTokenHash = null;
        if (!data?.session || !data?.user?.id || data.session.user.id !== data.user.id) {
            throw new AppError("Die Einladung konnte nicht bestätigt werden. Bitte wende dich an den Administrator.");
        }
        inviteUserId = data.user.id;
        showAuthView("invite-setup");
        $("invite-email").value = data.user.email || "";
        recoveryMessage("invite-setup-message");
    } catch (error) {
        const code = String(error?.code ?? "");
        if (["otp_expired", "access_denied", "user_not_found", "validation_failed"].includes(code) || Number(error?.status) === 403) {
            inviteTokenHash = null;
        }
        recoveryMessage("invite-accept-message", !inviteTokenHash
            ? "Die Einladung ist ungültig, abgelaufen oder bereits verwendet. Bitte wende dich an den Administrator."
            : errorText(error, "Die Einladung konnte nicht geprüft werden. Bitte versuche es erneut oder wende dich an den Administrator."), "error");
    } finally {
        setInviteBusy(false);
    }
});

$("invite-setup-form")?.addEventListener("input", () => {
    if (inviteUserId && !inviteFinished) recoveryMessage("invite-setup-message");
});

$("invite-setup-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    if (!inviteRoute || inviteBusy || !inviteUserId || inviteFinished || event.currentTarget.hidden) return;
    const password = $("invite-password").value;
    const confirmation = $("invite-confirm-password").value;
    const messageId = "invite-setup-message";
    const validationError = newPasswordValidationError(password, confirmation);
    if (validationError) {
        recoveryMessage(messageId, validationError, "error");
        return;
    }
    setInviteBusy(true);
    hidePasswordFields(event.currentTarget);
    recoveryMessage(messageId, "Passwort wird gespeichert ...");
    try {
        const verified = await result(supabase.auth.getUser());
        if (verified?.user?.id !== inviteUserId) {
            throw new AppError("Die Einrichtungssitzung ist ungültig. Bitte verwende die Passwort-Wiederherstellung.");
        }
        const updated = await result(supabase.auth.updateUser({ password }));
        if (updated?.user?.id !== inviteUserId) {
            throw new AppError("Die Passwortspeicherung konnte nicht bestätigt werden.");
        }
        inviteFinished = true;
        inviteUserId = null;
        $("invite-setup-form").reset();
        let logoutFailed = false;
        try {
            await result(supabase.auth.signOut({ scope: "local" }));
        } catch {
            logoutFailed = true;
        }
        for (const element of $("invite-setup-form").querySelectorAll("label, input, .password-field, #invite-password-hint, #invite-password-requirements, #invite-setup-submit")) {
            element.hidden = true;
        }
        $("invite-setup-title").textContent = "Konto erfolgreich eingerichtet";
        $("invite-cancel-button").textContent = "Zur Anmeldung";
        recoveryMessage(messageId, logoutFailed
            ? "Dein Passwort wurde gespeichert. Die temporäre Abmeldung konnte nicht bestätigt werden. Du kannst zur Anwendung zurückkehren."
            : "Dein Konto ist bereit. Melde dich mit deiner E-Mail-Adresse und deinem neuen Passwort an. Dein Profil kannst du im Benutzerkonto und dein Arbeitsverhältnis in den Einstellungen einrichten.", logoutFailed ? "error" : "success");
    } catch (error) {
        const code = String(error?.code ?? "");
        if (error instanceof AppError || ["session_expired", "session_not_found", "bad_jwt", "refresh_token_not_found", "current_password_required", "current_password_mismatch"].includes(code) || error?.name === "AuthSessionMissingError" || Number(error?.status) === 401) {
            inviteUserId = null;
            $("invite-setup-form").reset();
            recoveryMessage(messageId, "Die Einrichtung konnte nicht abgeschlossen werden. Bitte verwende die Passwort-Wiederherstellung oder wende dich an den Administrator.", "error");
        } else {
            recoveryMessage(messageId, errorText(error, "Das Passwort konnte nicht gespeichert werden. Bitte versuche es erneut."), "error");
        }
    } finally {
        setInviteBusy(false);
    }
});

async function leaveInvitation() {
    if (!inviteRoute || inviteBusy) return;
        const userId = inviteUserId;

    if (inviteUserId && !inviteFinished && !await askConfirm(
        "Kontoeinrichtung abbrechen?",
        "Die Einladung wurde bereits angenommen. Du kannst anschließend die Passwort-Wiederherstellung verwenden.",
        "Einrichtung abbrechen"
    )) return;

    if (inviteBusy || inviteUserId !== userId) return;
    setInviteBusy(true);
    inviteTokenHash = null;
    $("invite-setup-form").reset();
    try {
        if (!inviteFinished) await result(supabase.auth.signOut({ scope: "local" }));
    } catch {
        // Die ausschließlich im Speicher gehaltene Sitzung wird beim Verlassen verworfen.
    } finally {
        inviteUserId = null;
        window.location.replace(appUrl.href);
    }
}

$("invite-back-button")?.addEventListener("click", leaveInvitation);
$("invite-cancel-button")?.addEventListener("click", leaveInvitation);

// ==========================================
// 23B. ZWEI-FAKTOR-AUTHENTIFIZIERUNG
// ==========================================

async function getMfaLevel(session) {
    if (!session?.user?.id || !session.access_token) {
        throw new AppError("Bitte melde dich erneut an.");
    }
    const level = await result(supabase.auth.mfa.getAuthenticatorAssuranceLevel(session.access_token));
    if (!["aal1", "aal2"].includes(level?.currentLevel) ||
        !["aal1", "aal2"].includes(level?.nextLevel)) {
        throw new AppError("Die Sicherheitsstufe konnte nicht bestimmt werden.");
    }
    return level;
}

async function getMfaDecision(session) {
    const level = await getMfaLevel(session);
    if (level.currentLevel === "aal2" || level.nextLevel === "aal1") return null;
    const factors = await result(supabase.auth.mfa.listFactors());
    const verified = factors.all.filter(f => f.factor_type === "totp" && f.status === "verified");
    if (!verified.length) throw new AppError("Kein unterstützter Sicherheitsfaktor verfügbar. Bitte wende dich an den Administrator.");
    return verified;
}

function setMfaCodeBusy(value) {
    mfaCodeBusy = value;
    if (!$("mfa-code-form")) return;
    Array.from($("mfa-code-form").elements).forEach(control => control.disabled = value);
}

function clearMfaChallenge() {
    mfaChallenge = null;
    $("mfa-code-form")?.reset();
    $("mfa-factor-choice")?.replaceChildren();
    if ($("mfa-code-message")) recoveryMessage("mfa-code-message");
}

function lockNormalAuth() {
    normalAuthBlocked = true;

    finishAppDialog(null);
    closeAvatarDialog();
    avatarSelection = null;
    $("avatar-file").value = "";
    updateAvatarControls();
    trashEntries = [];
    trashLoaded = false;
    renderTrash();
    $("app").hidden = true;
    $("floating-add-button").hidden = true;
    $("login-screen").hidden = false;
    stopSettingsRealtime();
    hidePasswordFields();
    $("password-form").reset();
    clearMfaEnrollment();
}

function showMfaChallenge(mode, user, factors) {
    if (!$("mfa-code-form")) throw new AppError("Bitte aktualisiere die Anwendung.");
    const choice = $("mfa-factor-choice");
    const previous = mfaChallenge?.userId === user.id ? choice.value : "";
    choice.replaceChildren(...factors.map(f => new Option(f.friendly_name || "Authenticator", f.id)));
    if (factors.some(f => f.id === previous)) choice.value = previous;
    if (mfaChallenge?.userId !== user.id || mfaChallenge?.mode !== mode) {
        $("mfa-code").value = "";
        recoveryMessage("mfa-code-message");
        mfaChallenge = { mode, userId: user.id };
    }
    $("app").hidden = true;
    $("floating-add-button").hidden = true;
    $("login-screen").hidden = false;
    showAuthView("mfa");
    $("login-description").textContent = user.email || "Sicherheitsbestätigung";
    setMfaCodeBusy(mfaCodeBusy);
}

function scheduleNormalAuth(session) {
    if (authLinkRoute) return;
    normalSession = session || null;
    const revision = ++authRevision;
    normalAuthChecking = true;
    if (!session?.user || currentUser?.id !== session.user.id) lockNormalAuth();
    setTimeout(() => checkNormalAuth(session, revision), 0);
}

async function checkNormalAuth(session, revision) {
    if (revision !== authRevision) return;
    try {
        if (!session?.user) {
            const needsLogin = currentUser || mfaChallenge ||
                ($("mfa-retry-form") && !$("mfa-retry-form").hidden) ||
                ($("mfa-code-form") && !$("mfa-code-form").hidden);
            clearMfaChallenge();
            if (needsLogin) {
                showAuthView("login");
                await activateUser(null);
            }
            if (revision === authRevision) normalAuthBlocked = false;
            return;
        }
        if (currentUser && currentUser.id !== session.user.id) await activateUser(null);
        if (revision !== authRevision) return;
        const factors = await getMfaDecision(session);
        if (revision !== authRevision) return;
        if (factors) {
            lockNormalAuth();
            showMfaChallenge("normal", session.user, factors);
            return;
        }
        clearMfaChallenge();
        showAuthView("login");
        loginMessage("");
        const alreadyActive = currentUser?.id === session.user.id;
        normalAuthBlocked = false;
        await activateUser(session.user);
        if (revision !== authRevision) return;
        updateMfaControls();
        if (alreadyActive && revision === authRevision && !normalAuthBlocked) {
            if (!settingsRealtimeChannel) startSettingsRealtime(session.user.id, accountEpoch);
            if (!mfaManageBusy) refreshData();
        }
    } catch (error) {
        if (revision !== authRevision) return;
        // Nur sperren: Arbeitszeitentwurf und Einstellungen bleiben im Speicher.
        lockNormalAuth();
        clearMfaChallenge();
        if ($("mfa-retry-form")) {
            showAuthView("mfa-retry");
            recoveryMessage("mfa-retry-message", errorText(error, "Sicherheitsprüfung fehlgeschlagen. Bitte versuche es erneut."), "error");
        } else {
            showAuthView("login");
            loginMessage(errorText(error, "Bitte aktualisiere die Anwendung."));
        }
    } finally {
        if (revision === authRevision) normalAuthChecking = false;
    }
}

function recheckNormalAuth() {
    if (authLinkRoute || !normalSession || normalAuthChecking || mfaManageBusy ||
        loginBusy || mfaCodeBusy || mfaChallenge || busy || passkeyBusy || passwordBusy) return;
    if (!navigator.onLine) {
        if (!normalAuthBlocked) refreshData();
        else if ($("mfa-retry-form") && !$("mfa-retry-form").hidden)
            recoveryMessage("mfa-retry-message", "Bitte überprüfe deine Internetverbindung.", "error");
        return;
    }
    scheduleNormalAuth(normalSession);
}

$("mfa-retry-form")?.addEventListener("submit", event => {
    event.preventDefault();
    recheckNormalAuth();
});

$("mfa-retry-cancel")?.addEventListener("click", async () => {
    if (normalAuthChecking || mfaCodeBusy) return;
    try {
        await result(supabase.auth.signOut({ scope: "local" }));
        scheduleNormalAuth(null);
    } catch (error) {
        recoveryMessage("mfa-retry-message", errorText(error, "Abmeldung fehlgeschlagen."), "error");
    }
});

function readMfaCode(id) {
    const code = $(id).value.trim();
    if (!/^\d{6}$/.test(code)) throw new AppError("Bitte gib einen sechsstelligen Sicherheitscode ein.");
    return code;
}

$("mfa-code-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    const pending = mfaChallenge;
    if (!pending || mfaCodeBusy || event.currentTarget.hidden) return;
    setMfaCodeBusy(true);
    recoveryMessage("mfa-code-message");
    try {
        const code = readMfaCode("mfa-code");
        const before = await result(supabase.auth.getSession());
        if (before.session?.user.id !== pending.userId || mfaChallenge !== pending) {
            throw new AppError("Die Sitzung ist nicht mehr gültig. Bitte melde dich erneut an.");
        }
        const level = await getMfaLevel(before.session);
        if (mfaChallenge !== pending) return;
        if (level.currentLevel !== "aal2") {
            const factorId = $("mfa-factor-choice").value;
            await result(supabase.auth.mfa.challengeAndVerify({ factorId, code }));
        }
        const { session } = await result(supabase.auth.getSession());
        if (session?.user.id !== pending.userId || (await getMfaLevel(session)).currentLevel !== "aal2") {
            throw new AppError("Die Sicherheitsbestätigung konnte nicht abgeschlossen werden.");
        }
        if (pending.mode === "recovery") {
            const { user } = await result(supabase.auth.getUser());
            if (user?.id !== pending.userId) throw new AppError("Die Wiederherstellungssitzung ist ungültig.");
            clearMfaChallenge();
            completeRecoveryAccess(user);
            setRecoveryBusy(false);
        } else if (mfaChallenge === pending && normalSession?.user.id === pending.userId) {
            scheduleNormalAuth(session);
        }
    } catch (error) {
        if (mfaChallenge?.userId === pending.userId) {
            recoveryMessage("mfa-code-message", errorText(error, "Sicherheitsbestätigung fehlgeschlagen."), "error");
        }
    } finally {
        $("mfa-code").value = "";
        setMfaCodeBusy(false);
    }
});

$("mfa-code-cancel")?.addEventListener("click", async () => {
    if (!mfaChallenge || mfaCodeBusy) return;
    const recovery = mfaChallenge.mode === "recovery";
    setMfaCodeBusy(true);
    try {
        await result(supabase.auth.signOut({ scope: "local" }));
        if (!recovery) scheduleNormalAuth(null);
        else clearMfaChallenge();
    } catch (error) {
        if (!recovery) recoveryMessage("mfa-code-message", errorText(error, "Abmeldung fehlgeschlagen."), "error");
    } finally {
        setMfaCodeBusy(false);
        if (recovery) window.location.replace(appUrl.href);
    }
});

function clearMfaEnrollment() {
    mfaEnrollment = null;
    $("mfa-enroll-form")?.reset();
    $("mfa-qr")?.removeAttribute("src");
    if ($("mfa-secret")) $("mfa-secret").value = "";
    if ($("mfa-enroll-form")) $("mfa-enroll-form").hidden = true;
}

function updateMfaControls() {
    if (!$("mfa-start-button")) return;
    const disabled = !currentUser || mfaManageBusy || normalAuthBlocked;
    $("mfa-start-button").disabled = disabled || Boolean(mfaEnrollment);
    $("mfa-factor-list").querySelectorAll("button").forEach(button => button.disabled = disabled || Boolean(mfaEnrollment));
    Array.from($("mfa-enroll-form").elements).forEach(control => control.disabled = disabled);
}

function resetMfaSettings() {
    mfaListRequest = null;
    clearMfaEnrollment();
    if (!$("mfa-details")) return;
    $("mfa-details").open = false;
    $("mfa-factor-list").replaceChildren();
    $("mfa-status").textContent = "Noch nicht geprüft";
    accountMessage("mfa-message");
    updateMfaControls();
}

async function loadMfaSettings() {
    const userId = currentUser?.id;
    const epoch = accountEpoch;
    if (!userId || !$("mfa-details")) return;
    const request = {};
    mfaListRequest = request;
    try {
        const { all } = await result(supabase.auth.mfa.listFactors());
        if (mfaListRequest !== request || !isActiveAccount(userId, epoch)) return;
        const factors = all.filter(f => f.factor_type === "totp");
        const count = factors.filter(f => f.status === "verified").length;
        $("mfa-status").textContent = count ? `Aktiviert (${count})` : "Nicht aktiviert";
        const list = $("mfa-factor-list");
        list.replaceChildren();
        for (const factor of factors) {
            const verified = factor.status === "verified";
            const item = node("div", "passkey-item");
            const info = node("div");
            info.append(node("strong", "", factor.friendly_name || "Authenticator"),
                node("p", "entry-meta", verified ? "Bestätigt" : "Einrichtung nicht abgeschlossen"));
                        item.append(info, actionButton(verified && count === 1 ? "2FA deaktivieren" : "Entfernen", "button danger", async () => {
                if (!isActiveAccount(userId, epoch) || mfaEnrollment) return;

                const disable = verified && count === 1;

                if (!await askConfirm(
                    disable ? "2FA deaktivieren?" : "Authenticator entfernen?",
                    disable
                        ? "Dein Konto verliert den zusätzlichen Schutz durch die Zwei-Faktor-Authentifizierung."
                        : "Möchtest du diesen Authenticator entfernen?",
                    disable ? "2FA deaktivieren" : "Entfernen",
                    "danger",
                    "shield"
                )) return;

                if (!isActiveAccount(userId, epoch) || normalAuthBlocked || mfaEnrollment) return;
                runMfaManagement(async () => {
                    await result(supabase.auth.mfa.unenroll({ factorId: factor.id }));
                    if (verified) await result(supabase.auth.refreshSession());
                    return "Authenticator entfernt.";
                });
            }));
            list.append(item);
        }
    } catch (error) {
        if (mfaListRequest === request && isActiveAccount(userId, epoch)) {
            $("mfa-status").textContent = "Status nicht verfügbar";
            $("mfa-factor-list").replaceChildren();
            accountMessage("mfa-message", errorText(error, "Authenticator konnten nicht geladen werden."), "error");
        }
    } finally {
        if (mfaListRequest === request) mfaListRequest = null;
        updateMfaControls();
    }
}

async function runMfaManagement(operation) {
    if (!currentUser || mfaManageBusy || busy || passkeyBusy || passwordBusy || normalAuthBlocked) return;
    const userId = currentUser.id;
    const epoch = accountEpoch;
    const active = () => isActiveAccount(userId, epoch);
    mfaManageBusy = true;
    updateMfaControls();
    accountMessage("mfa-message");
    try {
        const { session } = await result(supabase.auth.getSession());
        if (!active() || session?.user.id !== userId || await getMfaDecision(session)) {
            throw new AppError("Bitte bestätige zuerst deine Anmeldung erneut.");
        }
        if (!active()) return;
        const message = await operation(active);
        if (active() && message) accountMessage("mfa-message", message);
    } catch (error) {
        if (active()) accountMessage("mfa-message", errorText(error, "Authenticator-Vorgang fehlgeschlagen."), "error");
    } finally {
        if (active() && !normalAuthBlocked) await loadMfaSettings();
        mfaManageBusy = false;
        updateMfaControls();
    }
}

$("mfa-details")?.addEventListener("toggle", () => {
    if ($("mfa-details").open && currentUser) loadMfaSettings();
});

$("mfa-start-button")?.addEventListener("click", async () => {
    if (!currentUser || mfaEnrollment || mfaManageBusy || normalAuthBlocked) return;

    const userId = currentUser.id;
    const epoch = accountEpoch;

    const name = await askText(
        "Authenticator einrichten",
        "Name des Authenticators",
        "Authenticator " + new Date().toLocaleString("de-DE")
    );

    if (!name || !isActiveAccount(userId, epoch) || normalAuthBlocked || mfaEnrollment) return;
    runMfaManagement(async active => {
        const data = await result(supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: name, issuer: "Arbeitszeiterfassung" }));
        if (!active()) return;
        mfaEnrollment = data.id;
        const qr = data.totp?.qr_code || "";
        if (!data.totp?.secret) {
            clearMfaEnrollment();
            throw new AppError("Einrichtungsdaten konnten nicht angezeigt werden. Entferne den unbestätigten Authenticator und versuche es erneut.");
        }
        const image = $("mfa-qr");
        image.hidden = !/^data:image\/(svg\+xml|png)[;,]/i.test(qr);
        if (!image.hidden) image.src = qr;
        $("mfa-secret").value = data.totp.secret;
        $("mfa-enroll-form").hidden = false;
    });
});

$("mfa-enroll-form")?.addEventListener("submit", event => {
    event.preventDefault();
    if (!mfaEnrollment) return;
    runMfaManagement(async active => {
        const code = readMfaCode("mfa-enroll-code");
        await result(supabase.auth.mfa.challengeAndVerify({ factorId: mfaEnrollment, code }));
        if (!active()) return;
        clearMfaEnrollment();
        const { session } = await result(supabase.auth.getSession());
        if (session?.user.id !== currentUser?.id || (await getMfaLevel(session)).currentLevel !== "aal2") {
            throw new AppError("Sicherheitsstufe konnte nicht bestätigt werden. Bitte melde dich erneut an.");
        }
        if (!active()) return;
        return "Zwei-Faktor-Authentifizierung eingerichtet. Bewahre einen unabhängigen Ersatz-Authenticator auf.";
    });
});

$("mfa-enroll-cancel")?.addEventListener("click", () => {
    if (!mfaEnrollment) return;
    runMfaManagement(async active => {
        await result(supabase.auth.mfa.unenroll({ factorId: mfaEnrollment }));
        if (!active()) return;
        clearMfaEnrollment();
        return "Einrichtung abgebrochen.";
    });
});

// ==========================================
// 24. LIVE-PASSWORTANFORDERUNGEN
// ==========================================

function getPasswordRequirements(password) {
    return {
        length: Array.from(password).length >= 8,
        number: /[0-9]/.test(password),
        lowercase: /[a-z]/.test(password),
        uppercase: /[A-Z]/.test(password),
        special: /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>/?`~]/.test(password)
    };
}

function newPasswordValidationError(password, confirmation) {
    const requirements = getPasswordRequirements(password);
    const confirmationTooShort = Array.from(confirmation).length < 8;

    if (!requirements.length && confirmationTooShort) {
        return "Die beiden neuen Passwörter müssen mindestens 8 Zeichen enthalten.";
    }
    if (!requirements.length) {
        return "Das neue Passwort muss mindestens 8 Zeichen enthalten.";
    }
    if (confirmationTooShort) {
        return "Die Passwortwiederholung muss mindestens 8 Zeichen enthalten.";
    }
    if (!Object.values(requirements).every(Boolean)) {
        return "Das neue Passwort muss alle angezeigten Passwortanforderungen erfüllen.";
    }
    if (new TextEncoder().encode(password).length > 72) {
        return "Das neue Passwort darf maximal 72 UTF-8-Bytes enthalten. Bitte verwende ein kürzeres Passwort.";
    }
    if (password !== confirmation) {
        return "Die neuen Passwörter stimmen nicht überein.";
    }
    return "";
}

function initPasswordRequirements() {
    const fields = [
        ["new-password", "password-requirements"],
        ["recovery-new-password", "recovery-password-requirements"],
        ["invite-password", "invite-password-requirements"]
    ];

    for (const [inputId, listId] of fields) {
        const input = $(inputId);
        const list = $(listId);
        if (!input || !list) continue;
        const update = () => {
            const requirements = getPasswordRequirements(input.value);
            for (const item of list.querySelectorAll("[data-rule]")) {
                const met = requirements[item.dataset.rule] === true;
                item.classList.toggle("is-met", met);
                item.classList.toggle("is-unmet", !met);
                item.querySelector(".password-rule-icon").textContent = met ? "✓" : "×";
                item.querySelector(".password-rule-status").textContent = met ? " (erfüllt)" : " (nicht erfüllt)";
            }
        };
        input.addEventListener("input", update);
        input.addEventListener("change", update);
        input.addEventListener("focus", update);
        input.form.addEventListener("submit", update, true);
        input.form.addEventListener("reset", () => queueMicrotask(update));
        window.addEventListener("pageshow", update);
        $("password-details").addEventListener("toggle", update);
        update();
    }
}

initPasswordRequirements();

// ==========================================
// 24A. INDIVIDUELLE AKZENTFARBEN
// ==========================================

function parseAccentColor(value) {
    if (typeof value !== "string") return null;
    const color = value.trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(color) ? color : null;
}

function normalizeAccentColor(value) {
    return parseAccentColor(value) || defaults.accent_color;
}

function accentRgb(color) {
    return [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16));
}

function mixAccentColors(from, to, amount) {
    const target = accentRgb(to);
    return "#" + accentRgb(from).map((channel, index) =>
        Math.round(channel + (target[index] - channel) * amount)
            .toString(16).padStart(2, "0")
    ).join("");
}

function accentLuminance(color) {
    const [r, g, b] = accentRgb(color).map(channel => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function accentContrast(first, second) {
    const a = accentLuminance(first);
    const b = accentLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function accentReadableColor(color, dark) {
    const background = dark ? "#52627a" : "#9bb9d8";
    const target = dark ? "#ffffff" : "#000000";
    for (let step = 0; step <= 100; step++) {
        const candidate = mixAccentColors(color, target, step / 100);
        if (accentContrast(candidate, background) >= 4.5) return candidate;
    }
    return target;
}

function applyAccentColor(value) {
    const color = normalizeAccentColor(value);
    const root = document.documentElement;
    const theme = root.dataset.theme || "system";
    const dark = theme === "dark" ||
        (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    root.dataset.accentColor = color;

    const foreground = accentReadableColor(color, dark);
    const onFill = accentContrast(color, "#000000") >= accentContrast(color, "#ffffff")
        ? "#000000" : "#ffffff";
    const hover = mixAccentColors(color, onFill === "#000000" ? "#ffffff" : "#000000", 0.12);
    const rgb = accentRgb(color).join(", ");
    const properties = {
        "--primary": foreground,
        "--primary-hover": mixAccentColors(foreground, dark ? "#ffffff" : "#000000", 0.12),
        "--primary-soft": `rgba(${rgb}, ${dark ? 0.15 : 0.10})`,
        "--accent-fill": color,
        "--accent-fill-hover": hover,
        "--accent-on-fill": onFill,
        "--accent-glow": `rgba(${rgb}, 0.25)`,
        "--accent-glass-spot": mixAccentColors(dark ? "#142033" : "#eaf0f8", color, dark ? 0.18 : 0.30),
        "--accent-glass-secondary": mixAccentColors(dark ? "#142033" : "#eaf0f8", color, dark ? 0.11 : 0.17),
        "--accent-glass-end": mixAccentColors(dark ? "#101a2b" : "#dce7f8", color, dark ? 0.12 : 0.22)
    };
    for (const [name, property] of Object.entries(properties)) {
        // Standardblau behält die bisherigen CSS-Farben in beiden Designs.
        if (color === defaults.accent_color) root.style.removeProperty(name);
        else root.style.setProperty(name, property);
    }
}

function renderAccentColor() {
    const saved = normalizeAccentColor(settings.accent_color);
    const draft = currentUser ? accentDraft : null;
    const color = draft?.value ?? saved;
    applyAccentColor(color);

    const form = $("accent-color-form");
    if (!form) return;
    const text = $("accent-hex");
    const picker = $("accent-picker");
    const input = draft?.text ?? saved.toUpperCase();
    const valid = parseAccentColor(input);
    const disabled = !currentUser || normalAuthBlocked || Boolean(pendingAccent);
    if (text.value !== input) text.value = input;
    if (picker.value !== color) picker.value = color;
    text.setAttribute("aria-invalid", String(!valid));
    $("accent-hex-error").hidden = Boolean(valid);
    $("accent-current").textContent = draft
        ? `Vorschau: ${color.toUpperCase()} – noch nicht gespeichert`
        : `Gespeichert: ${saved.toUpperCase()}`;
    for (const button of form.querySelectorAll("button[data-accent]")) {
        button.setAttribute("aria-pressed", String(button.dataset.accent === color));
    }
    for (const control of form.elements) control.disabled = disabled;
    $("accent-save").disabled = disabled || !draft || !valid;
    $("accent-cancel").disabled = disabled || !draft;
}

function previewAccentColor(text) {
    if (!currentUser || normalAuthBlocked || pendingAccent) return;
    const valid = parseAccentColor(text);
    accentDraft = {
        text,
        value: valid || accentDraft?.value || normalizeAccentColor(settings.accent_color)
    };
    renderAccentColor();
}

function initAccentControls() {
    const form = $("accent-color-form");
    if (!form) return;
    form.querySelectorAll("button[data-accent]").forEach(button => {
        button.addEventListener("click", () => previewAccentColor(button.dataset.accent.toUpperCase()));
    });
    $("accent-picker").addEventListener("input", event =>
        previewAccentColor(event.currentTarget.value.toUpperCase()));
    $("accent-picker").addEventListener("change", event =>
        previewAccentColor(event.currentTarget.value.toUpperCase()));
    $("accent-hex").addEventListener("input", event => previewAccentColor(event.currentTarget.value));
    $("accent-cancel").addEventListener("click", () => {
        if (!currentUser || pendingAccent || normalAuthBlocked) return;
        accentDraft = null;
        renderAccentColor();
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!currentUser || !accentDraft || pendingAccent || normalAuthBlocked) return;
        if (busy || mfaManageBusy || passkeyBusy || passwordBusy) {
            showMessage("Bitte den laufenden Vorgang abschließen und erneut versuchen.", "error");
            return;
        }
        const color = parseAccentColor(accentDraft.text);
        if (!color) return;
        if (color === normalizeAccentColor(settings.accent_color)) {
            accentDraft = null;
            renderAccentColor();
            return;
        }
        const userId = currentUser.id;
        const epoch = accountEpoch;
        const pending = { userId, epoch };
        pendingAccent = pending;
        renderAccentColor();
        try {
            const saved = await saveOperation(async id => {
                await updateUserSettings(id, { accent_color: color });
                if (isActiveAccount(userId, epoch)) settings.accent_color = color;
            }, "Akzentfarbe gespeichert.");
            if (saved && isActiveAccount(userId, epoch)) accentDraft = null;
        } finally {
            if (pendingAccent === pending) pendingAccent = null;
            if (isActiveAccount(userId, epoch)) renderAccentColor();
        }
    });
}

initAccentControls();

// ==========================================
// 24B. PAPIERKORB
// ==========================================

function trashDateTime(value) {
    return new Date(value).toLocaleString("de-DE", {
        dateStyle: "short", timeStyle: "short"
    });
}

function trashExpiry(entry) {
    const date = new Date(entry.deleted_at);
    date.setUTCDate(date.getUTCDate() + 30);
    return trashDateTime(date);
}

function trashControlsDisabled() {
    return !currentUser || normalAuthBlocked || !trashLoaded || Boolean(pendingTrash);
}

function renderTrash() {
    const list = $("trash-list");
    const count = $("trash-count");
    const restore = $("trash-restore-all");
    const clear = $("trash-empty");
    if (!list || !count || !restore || !clear) return;

    const disabled = trashControlsDisabled();
    restore.disabled = clear.disabled = disabled || !trashEntries.length;
    count.textContent = trashLoaded ? `${trashEntries.length} ${trashEntries.length === 1 ? "Eintrag" : "Einträge"}` : "–";

    if (!currentUser || normalAuthBlocked || !trashLoaded) {
        emptyState(list, "Papierkorb noch nicht geladen.");
    } else if (!trashEntries.length) {
        emptyState(list, "Dein Papierkorb ist leer.");
    } else {
        renderEntryList(list, trashEntries, false, true);
    }
}

function trashEntryActions(entry) {
    const actions = node("div", "entry-actions trash-entry-actions");
    const userId = currentUser?.id;
    const epoch = accountEpoch;
    const restore = actionButton("Wiederherstellen", "trash-restore-button", () => {
        if (isActiveAccount(userId, epoch)) runTrashAction(true, entry.id);
    });
    const remove = actionButton("Endgültig löschen", "delete-button", () => {
        if (isActiveAccount(userId, epoch)) runTrashAction(false, entry.id);
    });
    restore.disabled = remove.disabled = trashControlsDisabled();
    actions.append(restore, remove);
    return actions;
}

async function runTrashAction(restore, id = null) {
    if (trashControlsDisabled()) return;
    if (busy || mfaManageBusy || passkeyBusy || passwordBusy) {
        showMessage("Bitte den laufenden Vorgang abschließen.", "error");
        return;
    }
    if (!trashEntries.length || (id && !trashEntries.some(entry => entry.id === id))) return;

    const all = id === null;
    const target = all ? "alle Arbeitszeiten im Papierkorb" : "diese Arbeitszeit";
    const question = restore
        ? `Möchtest du ${target} wiederherstellen?`
        : `Möchtest du ${target} endgültig löschen? Dieser Vorgang kann nicht rückgängig gemacht werden.`;
        const userId = currentUser.id;
    const epoch = accountEpoch;

    if (!await askConfirm(
        restore ? "Arbeitszeiten wiederherstellen?" : "Endgültig löschen?",
        question,
        restore ? "Wiederherstellen" : "Endgültig löschen",
        restore ? "success" : "danger",
        restore ? "restore" : "trash"
    )) return;

    if (!isActiveAccount(userId, epoch) || trashControlsDisabled() || busy ||
        mfaManageBusy || passkeyBusy || passwordBusy) return;

    if (!trashEntries.length || (id && !trashEntries.some(entry => entry.id === id))) return;
    const pending = { userId, epoch };
    pendingTrash = pending;
    renderTrash();

    try {
        await saveOperation(async uid => {
            let count;
            if (restore) {
                count = await result(supabase.rpc("restore_work_entries_from_trash", {
                    p_entry_id: id,
                    p_restore_all: all
                }));
            } else {
                let query = supabase.from("work_entries_trash")
                    .delete({ count: "exact" })
                    .eq("user_id", uid);
                if (!all) query = query.eq("id", id);
                const response = await query;
                if (response.error) throw response.error;
                count = response.count;
            }
            if (!Number.isInteger(count) || count < 1) {
                throw new AppError("Kein Eintrag mehr verfügbar. Bitte synchronisiere die Daten erneut.");
            }
        }, restore
            ? (all ? "Papierkorb wiederhergestellt." : "Arbeitszeit wiederhergestellt.")
            : (all ? "Papierkorb geleert." : "Arbeitszeit endgültig gelöscht."));
    } finally {
        if (pendingTrash === pending) pendingTrash = null;
        if (isActiveAccount(userId, epoch)) renderTrash();
    }
}

$("trash-restore-all")?.addEventListener("click", () => runTrashAction(true));
$("trash-empty")?.addEventListener("click", () => runTrashAction(false));
$("trash-details")?.addEventListener("toggle", () => {
    if ($("trash-details").open && currentUser && !normalAuthBlocked) refreshData();
});

// ==========================================
// 25. INITIALISIERUNG
// ==========================================
resetEntryForm();

renderAll();

applyTheme("system");
setLoginBusy(false);
setRecoveryBusy(false);
$("forgot-password-button").hidden = authLinkRoute;
if (inviteRoute) startInvitation();
else if (recoveryRoute) startRecovery();
