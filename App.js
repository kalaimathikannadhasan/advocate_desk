// Advocate Desk single-file frontend update.
// Existing Supabase tables and storage are reused. Status must accept Won.
// Storage SELECT/INSERT/DELETE policies must restrict access to the owner.
// Hearing reminders are in-app only; background alarms require Expo setup.
// Supreme Court section links to official sources; no automatic feed is implemented.
// Fee summaries aggregate existing records, not a separate instalment ledger.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SafeAreaView, View, Text, TextInput, TouchableOpacity,
  ScrollView, StyleSheet, Alert, Modal, KeyboardAvoidingView, Platform, Linking, AppState
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { supabase } from "./lib/supabase";
import LoginScreen from "./screens/login";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { decode } from "base64-arraybuffer";
import * as XLSX from "xlsx";

const BUCKET = "advocate-documents";
const MAX_BYTES = 10 * 1024 * 1024;
const allowedTypes = {
  pdf: "application/pdf", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", txt: "text/plain"
};
const documentFolder = (uid, kind, id) => `${uid}/${kind}/${id}`;
const displayFileName = name => name.replace(/^\d+-[a-z0-9]+__/, "");
async function listDocuments(uid, kind, id) {
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await supabase.storage.from(BUCKET).list(documentFolder(uid, kind, id), {
      limit: 100, offset, sortBy: { column: "name", order: "asc" }
    });
    if (error) throw error;
    rows.push(...(data || []).filter(row => row.id));
    if ((data || []).length < 100) return rows;
  }
}
async function fetchExportRows(table, uid) {
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await supabase.from(table).select("*").eq("user_id", uid)
      .order("id", { ascending: true }).range(offset, offset + 99);
    if (error) throw error;
    rows.push(...(data || []));
    if ((data || []).length < 100) return rows;
  }
}
function addExportSheet(book, name, rows, columns) {
  const sheet = XLSX.utils.aoa_to_sheet([columns, ...rows.map(row => columns.map(key => {
    const value = row[key];
    return value == null ? "" : typeof value === "object" ? JSON.stringify(value) : value;
  }))]);
  sheet["!cols"] = columns.map(key => ({ wch: Math.max(16, Math.min(32, key.length + 4)) }));
  sheet["!autofilter"] = { ref: sheet["!ref"] };
  XLSX.utils.book_append_sheet(book, sheet, name);
}
async function saveWorkbook(book, filename) {
  if (Platform.OS === "web") {
    XLSX.writeFile(book, filename, { bookType: "xlsx" });
    return;
  }
  if (!(await Sharing.isAvailableAsync())) throw new Error("File sharing is not available on this device.");
  const uri = FileSystem.cacheDirectory + filename;
  try {
    await FileSystem.writeAsStringAsync(uri, XLSX.write(book, { type: "base64", bookType: "xlsx" }), { encoding: FileSystem.EncodingType.Base64 });
    await Sharing.shareAsync(uri, { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", UTI: "org.openxmlformats.spreadsheetml.sheet" });
  } finally { await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {}); }
}




const tabs = [
  "Dashboard", "Clients", "Cases", "Civil Cases",
  "Criminal Cases", "Won Cases", "Court Orders",
  "Supreme Court", "eCourts", "Notifications",
  "Hearings", "Fees", "Documents", "Advocate"
];

const TAB_ROUTES = {
  Dashboard: "/dashboard",
  Clients: "/clients",
  Cases: "/cases",
  "Civil Cases": "/civil-cases",
  "Criminal Cases": "/criminal-cases",
  "Won Cases": "/won-cases",
  "Court Orders": "/court-orders",
  "Supreme Court": "/supreme-court",
  eCourts: "/ecourts",
  Notifications: "/notifications",
  Hearings: "/hearings",
  Fees: "/fees",
  Documents: "/documents",
  Advocate: "/advocate"
};

const getTabFromPath = (pathname) => {
  const matchedTab = Object.keys(TAB_ROUTES).find(
    tab => TAB_ROUTES[tab] === pathname
  );

  return matchedTab || "Dashboard";
};

const isWon = c => String(c.status || "").trim().toLowerCase() === "won";
const category = c => String(c.case_type || "").trim().toLowerCase();
// The cases table is the only source of the current hearing date.
const hearingLabel = row => row?.next_hearing || "Not set";
const isOpenCase = row => !/^(closed|disposed|won|lost|completed)$/i.test(String(row?.status || "").trim());
const groupCasesByClient = rows => {
  const groups = new Map();
  for (const row of rows) {
    const group = groups.get(row.client_id) || [];
    group.push(row); groups.set(row.client_id, group);
  }
  for (const group of groups.values()) group.sort((a,b) => (a.next_hearing || "9999-12-31").localeCompare(b.next_hearing || "9999-12-31"));
  return groups;
};

const emptyClient = { name: "", phone: "", email: "", address: "", notes: "" };
const emptyCase = {
  number: "", type: "Civil", client: "", court: "",
  next: "", petitioner: "", respondent: "", judge: "", notes: ""
};
const emptyPayment = {
  client: "", caseNo: "", total: "", paid: "", date: "", mode: "UPI"
};

const makeId = (prefix) => `${prefix}-${Date.now()}`;

function Field({ label, value, onChangeText, placeholder, keyboardType = "default" }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        style={s.input}
        value={String(value ?? "")}
        onChangeText={onChangeText}
        placeholder={placeholder || label}
        keyboardType={keyboardType}
      />
    </View>
  );
}

function Button({ title, onPress, secondary = false, disabled = false }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[s.button, secondary && s.secondaryButton, disabled && { opacity: 0.5 }]}
    >
      <Text style={[s.buttonText, secondary && s.secondaryButtonText]}>
        {title}
      </Text>
    </TouchableOpacity>
  );
}

function Stat({ title, value, color }) {
  return (
    <View style={[s.stat, { borderLeftColor: color }]}>
      <Text style={s.statValue}>{value}</Text>
      <Text style={s.muted}>{title}</Text>
    </View>
  );
}

// Web-only PWA installation; native Expo builds are unchanged.
function InstallAppButton() {
  const [installed, setInstalled] = useState(false);
  const [hint, setHint] = useState("");
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const media = window.matchMedia("(display-mode: standalone)");
    const update = () => setInstalled(media.matches || navigator.standalone === true || window.__advocateInstalled === true);
    update();
    window.addEventListener("appinstalled", update);
    media.addEventListener?.("change", update);
    return () => { window.removeEventListener("appinstalled", update); media.removeEventListener?.("change", update); };
  }, []);
  if (Platform.OS !== "web" || installed) return null;
  const install = async () => {
    const event = window.__advocateInstallPrompt;
    if (event) {
      window.__advocateInstallPrompt = null;
      try { await event.prompt(); const result = await event.userChoice; setHint(result.outcome === "accepted" ? "Installation requested." : "Installation cancelled. Use your browser menu to try again."); }
      catch (_) { setHint("Use your browser menu to install Advocate Desk."); }
    } else {
      setHint(/iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
        ? "In Safari, tap Share → Add to Home Screen → Add."
        : "Open Chrome or Edge menu → Install app or Add to Home screen. If unavailable, open the deployed HTTPS website in a supported browser.");
    }
  };
  return <View style={{ width: "100%", maxWidth: 380, alignSelf: "center", marginBottom: 10 }}>
    <TouchableOpacity accessibilityRole="button" onPress={install} style={{ borderWidth: 1, borderColor: "#93A5C0", borderRadius: 9, padding: 12, alignItems: "center", backgroundColor: "#FFFFFF" }}>
      <Text style={{ color: "#182B4D", fontWeight: "700" }}>↓  Install App</Text>
    </TouchableOpacity>
    {!!hint && <Text accessibilityRole="alert" style={{ color: "#536078", marginTop: 8, fontSize: 13 }}>{hint}</Text>}
  </View>;
}

function AuthEntry({ onAuthenticated }) {
  const [signup, setSignup] = useState(() => Platform.OS === 'web' && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('signup') === '1');
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const switchPage = (next) => {
    setSignup(next); setError(''); setNotice('');
    setForm({ name: '', email: '', phone: '', password: '', confirm: '' });
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (next) url.searchParams.set('signup', '1'); else url.searchParams.delete('signup');
      window.history.replaceState(null, '', url.toString());
    }
  };
  const register = async () => {
    if (lock.current) return;
    setError(''); setNotice('');
    const email = form.email.trim().toLowerCase();
    if (!form.name.trim() || !form.phone.trim()) return setError('Enter your full name and mobile number.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setError('Enter a valid email address.');
    if (!/^\+?[0-9]{7,15}$/.test(form.phone.trim())) return setError('Enter a valid mobile number (7–15 digits, optional +).');
    if (form.password.length < 8) return setError('Password must contain at least 8 characters.');
    if (form.password !== form.confirm) return setError('Passwords do not match.');
    lock.current = true; setBusy(true);
    try {
      const options = { data: { name: form.name.trim(), phone: form.phone.trim() } };
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        options.emailRedirectTo = window.location.origin + window.location.pathname;
      }
      const { data, error: authError } = await supabase.auth.signUp({ email, password: form.password, options });
      if (authError) throw authError;
      if (data?.session) {
        switchPage(false);
        onAuthenticated(data.session);
        return;
      }
      // No session may mean confirmation is required or the address is already registered.
      // Never bypass Supabase verification or expose whether an account exists.
      setForm(prev => ({ ...prev, password: '', confirm: '' }));
      setNotice('No login session was created. If email confirmation is enabled, check your inbox and spam folder. If you already have an account, return to Login.');
    } catch (e) { setError(e.message || 'Registration failed. Please try again.'); }
    finally { lock.current = false; setBusy(false); }
  };
 if (!signup) {
  return (
    <LoginScreen
      onSignup={() => switchPage(true)}
    />
  );
}
  return (
    <SafeAreaView style={s.safe}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 24, flexGrow: 1, justifyContent: 'center' }}>
          <View style={{ width: '100%', maxWidth: 480, alignSelf: 'center' }}>
            <Text style={s.brand}>ADVOCATE DESK</Text>
            <Text style={[s.heading, { marginTop: 16 }]}>Employee registration</Text>
            <Text style={s.muted}>Create your individual account.</Text>
            <View style={s.card}>
              {[
                ['name', 'Full name', 'default', false], ['email', 'Email address', 'email-address', false],
                ['phone', 'Mobile number', 'phone-pad', false], ['password', 'Password (minimum 8 characters)', 'default', true],
                ['confirm', 'Confirm password', 'default', true]
              ].map(([key, label, keyboardType, secure]) => (
                <View key={key} style={s.field}>
                  <Text style={s.label}>{label}</Text>
                  <TextInput style={s.input} value={form[key]} editable={!busy} onChangeText={value => setForm(prev => ({ ...prev, [key]: value }))} keyboardType={keyboardType} secureTextEntry={secure} autoCapitalize={key === 'name' ? 'words' : 'none'} autoCorrect={false} />
                </View>
              ))}
              {!!error && <Text accessibilityRole="alert" style={{ color: '#B91C1C', marginBottom: 8 }}>{error}</Text>}
              {!!notice && <Text accessibilityRole="alert" style={{ color: '#166534', marginBottom: 8 }}>{notice}</Text>}
              <Button title={busy ? 'Creating account...' : 'Create Account'} onPress={register} disabled={busy} />
              <Button title="Already have an account? Login" secondary onPress={() => switchPage(false)} disabled={busy} />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export default function App() {

    const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    let authEventReceived = false;

    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;

      if (error) console.log("Session Error:", error.message);

      if (!authEventReceived) setSession(data?.session ?? null);
      setAuthLoading(false);
    }).catch((error) => {
      if (!mounted) return;
      console.error("Session Error:", error.message);
      setAuthLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      if (!mounted) return;

      authEventReceived = true;
      setSession(newSession ?? null);
      setAuthLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);
  
const [tab, setTabState] = useState(() => {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    return getTabFromPath(window.location.pathname);
  }

  return "Dashboard";
});

// Update tab and browser URL
const setTab = (nextTab) => {
  setTabState(nextTab);

  if (Platform.OS === "web" && typeof window !== "undefined") {
    const path = TAB_ROUTES[nextTab] || "/dashboard";

    if (window.location.pathname !== path) {
      window.history.pushState({ tab: nextTab }, "", path);
    }
  }
};

// Browser back / forward support
useEffect(() => {
  if (Platform.OS !== "web") return;

  const handlePopState = () => {
    setTabState(getTabFromPath(window.location.pathname));
    setSearch("");
  };

  window.addEventListener("popstate", handlePopState);

  return () => {
    window.removeEventListener("popstate", handlePopState);
  };
}, []);


  const [clients, setClients] = useState([]);
  const [cases, setCases] = useState([]);
  const [payments, setPayments] = useState([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState("");
  const [editing, setEditing] = useState(null);
  const [formError, setFormError] = useState("");
  const [profileForm, setProfileForm] = useState({ name: "", phone: "", office: "" });
  const saveLock = useRef(false);
  const [search, setSearch] = useState("");
  const [documentTarget, setDocumentTarget] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [documentError, setDocumentError] = useState("");
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [documentBusy, setDocumentBusy] = useState(false);
  const activeUser = useRef(null);
  activeUser.current = session?.user?.id ?? null;

  const [clientForm, setClientForm] = useState({ ...emptyClient });
  const [caseForm, setCaseForm] = useState({ ...emptyCase });
  const [paymentForm, setPaymentForm] = useState({ ...emptyPayment });

  const [loggingOut, setLoggingOut] = useState(false);
  const logoutLock = useRef(false);
  const [logoutError, setLogoutError] = useState("");

  const handleLogout = async () => {
    if (logoutLock.current || saving || saveLock.current) return;
    logoutLock.current = true;
    setLoggingOut(true);
    setLogoutError("");
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) throw error;

      requestId.current += 1;
      setDocumentTarget(null); setDocuments([]); setDocumentError(""); setExportError("");
      setEditing(null);
      setFormError("");
      setProfileForm({ name: "", phone: "", office: "" });
      setSession(null);
      setClients([]);
      setCases([]);
      setPayments([]);
      setTab("Dashboard");
      setSearch("");
      setModal("");
      setClientForm({ ...emptyClient });
      setCaseForm({ ...emptyCase });
      setPaymentForm({ ...emptyPayment });
      setLoading(false);
    } catch (error) {
      const message = error?.message || "Please try again.";
      console.error("Logout Error:", message);
      setLogoutError(message);
    } finally {
      logoutLock.current = false;
      setLoggingOut(false);
    }
  };

  const confirmLogout = () => {
    if (logoutLock.current || saving || saveLock.current) return;
    if (Platform.OS === "web") {
      if (window.confirm("Are you sure you want to logout?")) {
        void handleLogout();
      }
      return;
    }
    Alert.alert("Logout", "Are you sure you want to logout?", [
      { text: "Cancel", style: "cancel" },
      { text: "Logout", style: "destructive", onPress: handleLogout },
    ]);
  };

  const getCurrentUser = async () => {
    const { data, error } = await supabase.auth.getUser();

    if (error) throw error;
    if (!data.user) throw new Error("Please login again.");

    return data.user;
  };

  const userId = session?.user?.id;
  const [cnr, setCnr] = useState("");
  const [courtResult, setCourtResult] = useState(null);
  const [courtError, setCourtError] = useState("");
  const [courtBusy, setCourtBusy] = useState(false);
  const courtRequest = useRef(0);
  const [courtAlerts, setCourtAlerts] = useState([]);
  const [alertOwner, setAlertOwner] = useState(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [autoCourtSync, setAutoCourtSync] = useState(true);
  const syncLock = useRef(false);
  const syncGeneration = useRef(0);
  const trackedCnr = row => (row.notes || "").match(/(?:^|\n)CNR: ([A-Z0-9]{16})(?:\r?\n|$)/)?.[1];
  const unreadCount = alertOwner === userId ? courtAlerts.filter(a => !a.read).length : 0;
  useEffect(() => {
    syncGeneration.current += 1;
    setCourtAlerts([]); setAlertOwner(userId); setSyncMessage("");
    setAutoCourtSync(true); setSyncBusy(false);
  }, [userId]);

  const alertRequest = useRef(0);
  const loadCourtAlerts = async (uid = userId) => {
    if (!uid || activeUser.current !== uid) return;
    const request = ++alertRequest.current;
    try {
      const { data, error } = await supabase.from("court_notifications").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(200);
      if (activeUser.current !== uid || request !== alertRequest.current) return;
      if (error) throw error;
      setCourtAlerts((data || []).map(a => ({ ...a, caseId: a.case_id, caseNumber: a.case_number, time: a.created_at })));
    } catch (error) {
      if (activeUser.current === uid && request === alertRequest.current) setSyncMessage("Notification history unavailable: " + (error.message || "Refresh failed"));
    }
  };
  useEffect(() => {
    if (!userId) return;
    void loadCourtAlerts(userId);

  }, [userId]);
  const markCourtRead = async (id) => {
    const uid = userId;
    if (!uid) return;
    let query = supabase.from("court_notifications").update({ read: true }).eq("user_id", uid);
    query = id == null ? query.eq("read", false) : query.eq("id", id);
    const { error } = await query;
    if (activeUser.current !== uid) return;
    if (error) setSyncMessage(error.message); else await loadCourtAlerts(uid);
  };

  const syncTrackedCases = async () => {
    if (!userId || syncLock.current || refreshingData.current || courtBusy || loading || saving || saveLock.current || logoutLock.current || loggingOut || modal) return;
    const uid = userId, generation = syncGeneration.current;
    const tracked = cases.filter(row => row.user_id === uid && trackedCnr(row) && isOpenCase(row));
    if (!tracked.length) { setSyncMessage("No imported CNR cases to check."); return; }
    syncLock.current = true; setSyncBusy(true); setSyncMessage("");
    let succeeded = 0, failed = 0, missingDates = 0, queued = 0;
    const failures = [];
    try {
      for (const row of tracked) {
        if (activeUser.current !== uid || syncGeneration.current !== generation) return;
        try {
          const key = trackedCnr(row);
          const { data, error } = await supabase.functions.invoke("fetch-court-case", { body: { cnr: key } });
          if (activeUser.current !== uid || syncGeneration.current !== generation) return;
          if (error) { let detail = error.message; try { const body = await error.context?.json(); detail = body?.error || detail; } catch (_) {} throw new Error(detail); }
          if (!data || data.cnr_number !== key || typeof data.case_number !== "string" || !data.case_number.trim()) throw new Error("Invalid court response");
          succeeded += 1;
          if (data.provider_refresh === "QUEUED" || data.provider_refresh === "PENDING") queued += 1;
          if (typeof data.next_hearing !== "string" || data.next_hearing < new Date(Date.now() + 330 * 60000).toISOString().slice(0,10)) missingDates += 1;
        } catch (e) { failed += 1; failures.push(`${row.case_number}: ${e.message || "Lookup failed"}`); }
      }
      if (activeUser.current !== uid || syncGeneration.current !== generation) return;
      const refreshed = await fetchAllData(true);
      await loadCourtAlerts(uid);
      if (activeUser.current === uid && syncGeneration.current === generation) setSyncMessage(`Checked ${succeeded} case(s); ${failed} failed. ${missingDates} response(s) without a current hearing date; ${queued} provider refresh(es) pending. ${refreshed ? "Saved case information refreshed. " : "Case refresh incomplete; retry Refresh All Data. "}${failures.join("; ")}`);
    } finally {
      syncLock.current = false;
      if (activeUser.current === uid && syncGeneration.current === generation) setSyncBusy(false);
    }
  };
  const syncLatest = useRef(syncTrackedCases);
  syncLatest.current = syncTrackedCases;
  const initialSync = useRef(null);
  useEffect(() => {
    if (!userId || !autoCourtSync || loading || saving || modal || courtBusy || !cases.some(c => c.user_id === userId && trackedCnr(c) && isOpenCase(c))) return;
    if (initialSync.current !== userId && !syncLock.current && !refreshingData.current && !logoutLock.current) {
      initialSync.current = userId;
      void syncLatest.current();
    }
  }, [userId, autoCourtSync, loading, saving, modal, courtBusy, cases]);
  useEffect(() => {
    if (!userId || !autoCourtSync) { initialSync.current = null; return; }
    const timer = setInterval(() => { void syncLatest.current(); }, 15 * 60 * 1000);
    return () => clearInterval(timer);
  }, [userId, autoCourtSync]);
  useEffect(() => {
    courtRequest.current += 1;
    setCnr(""); setCourtResult(null); setCourtError(""); setCourtBusy(false);
  }, [userId]);

  // Optional backend contract: deploy an authorised fetch-court-case Edge Function
  // returning { case_number, case_type, court_name, next_hearing, petitioner,
  // respondent, judge_name, court_case_status, cnr_number }.
  const fetchCourtCase = async () => {
    if (!userId || courtBusy || syncLock.current || !/^[A-Z0-9]{16}$/.test(cnr)) return;
    const request = ++courtRequest.current;
    setCourtBusy(true); setCourtError(""); setCourtResult(null);
    try {
      const { data, error } = await supabase.functions.invoke("fetch-court-case", { body: { cnr } });
      if (error) throw error;
      if (!data || typeof data.case_number !== "string" || !data.case_number.trim() || data.cnr_number !== cnr) {
        throw new Error("Invalid or unmatched court response.");
      }
      if (courtRequest.current === request && activeUser.current === userId) {
        setCourtResult(data);
        await fetchAllData(true);
        await loadCourtAlerts(userId);
      }
    } catch (error) {
      if (courtRequest.current === request && activeUser.current === userId) setCourtError("Live lookup unavailable: " + (error.message || "Check backend configuration.") + " Use the official portal and manual import instead.");
    } finally {
      if (courtRequest.current === request) setCourtBusy(false);
    }
  };

  const prepareCourtImport = () => {
    if (saving || loggingOut || !/^[A-Z0-9]{16}$/.test(cnr)) return;
    if (cases.some(c => (c.notes || "").includes("CNR: " + cnr))) {
      setCourtError("A case with this CNR is already saved. Edit the existing case instead."); return;
    }
    const r = courtResult || {};
    const str = v => typeof v === "string" ? v : "";
    const date = str(r.next_hearing);
    setEditing(null); setFormError("");
    setCaseForm({ ...emptyCase, number: str(r.case_number), type: str(r.case_type) || "Civil",
      court: str(r.court_name), next: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
      petitioner: str(r.petitioner), respondent: str(r.respondent), judge: str(r.judge_name),
      status: /disposed|closed/i.test(str(r.court_case_status)) ? "Closed" : "Active",
      notes: "CNR: " + cnr + "\nSource: " + (courtResult ? "Court data provider" : "Manual eCourts entry") + "\nCourt status: " + str(r.court_case_status) });
    setModal("case");
  };

  const requestId = useRef(0);
  const refreshingData = useRef(false);
  const [caseRefreshError, setCaseRefreshError] = useState("");
  const [lastCaseRefresh, setLastCaseRefresh] = useState(null);

  // Fetch each table independently after authentication is ready.
  const fetchAllData = useCallback(async (silent = false) => {
    if (!userId || activeUser.current !== userId) return false;
    const quiet = silent === true;
    const currentRequest = ++requestId.current;
    refreshingData.current = true;
    if (!quiet) setLoading(true);

    try {
      const tables = [
        ["client_details", setClients],
        ["cases", setCases],
        ["payments", setPayments],
      ];
      const results = await Promise.allSettled(tables.map(async ([table]) => {
        const rows = await fetchExportRows(table, userId);
        return rows.sort((a,b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      }));

      if (currentRequest !== requestId.current || activeUser.current !== userId) return false;
      const errors = [];
      results.forEach((result, index) => {
        const [table, setData] = tables[index];
        if (result.status === "fulfilled") {
          setData(result.value);
          if (table === "cases") { setLastCaseRefresh(new Date().toISOString()); setCaseRefreshError(""); }
          console.log(`${table}: ${result.value.length} rows loaded`);
        } else {
          const error = result.reason;
          console.error(`Supabase ${table}:`, error?.code, error?.message);
          errors.push(`${table}: ${error?.message || String(error)}`);
          if (table === "cases") setCaseRefreshError("Unable to refresh hearing dates. Displaying the last successfully loaded values.");
        }
      });
      if (errors.length && !quiet) Alert.alert("Database Error", errors.join("\n"));
      return errors.length === 0;
    } catch (error) {
      if (currentRequest === requestId.current) {
        console.error("Fetch Error:", error?.message);
        setCaseRefreshError("Unable to refresh case information. Please retry.");
        if (!quiet) Alert.alert("Database Error", error?.message || String(error));
      }
      return false;
    } finally {
      if (currentRequest === requestId.current) { refreshingData.current = false; setLoading(false); }
    }
  }, [userId]);

  useEffect(() => {
    if (authLoading) return;
    setClients([]);
    setCases([]);
    setPayments([]);
    setLastCaseRefresh(null); setCaseRefreshError(""); refreshingData.current = false;
    if (!userId) {
      setLoading(false);
      return;
    }
    fetchAllData();
    return () => { requestId.current += 1; refreshingData.current = false; };
  }, [authLoading, userId, fetchAllData]);

  // Read committed database changes from other sessions/devices as well.
  // No extra court API calls, no new Realtime publication required.
  useEffect(() => {
    if (!userId || authLoading) return;
    const refresh = () => {
      if (activeUser.current !== userId || refreshingData.current || saveLock.current || syncLock.current || logoutLock.current) return;
      void (async () => { await fetchAllData(true); if (activeUser.current === userId) await loadCourtAlerts(userId); })();
    };
    const timer = setInterval(refresh, 60000);
    const appState = Platform.OS !== "web" ? AppState.addEventListener("change", state => { if (state === "active") refresh(); }) : null;
    if (Platform.OS === "web" && typeof window !== "undefined") window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      appState?.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") window.removeEventListener("focus", refresh);
    };
  }, [authLoading, userId, fetchAllData]);

  useEffect(() => {
    setDocumentTarget(null); setDocuments([]); setDocumentError(""); setExportError("");
  }, [userId]);

  const runDocumentTask = async (task) => {
    if (saveLock.current || logoutLock.current || !userId) return;
    saveLock.current = true;
    setSaving(true); setDocumentBusy(true); setDocumentError("");
    try { await task(); }
    catch (error) { if (activeUser.current === userId) setDocumentError(error.message || String(error)); }
    finally { saveLock.current = false; setSaving(false); setDocumentBusy(false); }
  };

  const refreshDocuments = async (target) => {
    const rows = await listDocuments(userId, target.kind, target.id);
    if (activeUser.current === userId) setDocuments(target.orderOnly ? rows.filter(row => displayFileName(row.name).startsWith("CourtOrder_")) : rows);
  };

  const openDocuments = (kind, row) => runDocumentTask(async () => {
    const target = { kind: kind === "order" ? "case" : kind, orderOnly: kind === "order", id: row.id, title: kind === "client" ? row.name : row.case_number };
    setDocumentTarget(target); setDocuments([]);
    await refreshDocuments(target);
  });

  const uploadDocument = () => runDocumentTask(async () => {
    const target = documentTarget;
    if (!target) return;
    const result = await DocumentPicker.getDocumentAsync({ type: "*/*", multiple: false, copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (!asset) return;
    try {
      const ext = asset.name.split(".").pop().toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(allowedTypes, ext)) throw new Error("Unsupported file type. Choose PDF, Word, Excel, JPG, PNG or TXT.");
      if (asset.size != null && asset.size > MAX_BYTES) throw new Error("Maximum file size is 10 MB.");
      let bytes;
      if (Platform.OS === "web") {
        bytes = asset.file ? await asset.file.arrayBuffer() : await (await fetch(asset.uri)).arrayBuffer();
      } else {
        const info = await FileSystem.getInfoAsync(asset.uri);
        if (info.size > MAX_BYTES) throw new Error("Maximum file size is 10 MB.");
        bytes = decode(await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 }));
      }
      if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error("File must be non-empty and at most 10 MB.");
      if (activeUser.current !== userId) throw new Error("Session changed. Please sign in again.");
      const safeName = asset.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 150);
      const name = `${Date.now()}-${Math.random().toString(36).slice(2)}__${target.orderOnly ? "CourtOrder_" : ""}${safeName}`;
      const path = `${documentFolder(userId, target.kind, target.id)}/${name}`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, bytes, { contentType: allowedTypes[ext], upsert: false });
      if (error) throw error;
      await refreshDocuments(target);
    } finally {
      if (Platform.OS !== "web" && asset.uri.startsWith(FileSystem.cacheDirectory || "file://invalid")) {
        await FileSystem.deleteAsync(asset.uri, { idempotent: true }).catch(() => {});
      }
    }
  });

  const downloadDocument = (file) => runDocumentTask(async () => {
    const path = `${documentFolder(userId, documentTarget.kind, documentTarget.id)}/${file.name}`;
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60, { download: displayFileName(file.name) });
    if (error) throw error;
    if (activeUser.current !== userId) return;
    if (Platform.OS === "web") {
      const a = document.createElement("a");
      a.href = data.signedUrl; a.rel = "noopener noreferrer";
      document.body.appendChild(a); a.click(); a.remove();
    } else { await Linking.openURL(data.signedUrl); }
  });

  const openDocumentFile = file => runDocumentTask(async () => {
    const path = `${documentFolder(userId, documentTarget.kind, documentTarget.id)}/${file.name}`;
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60);
    if (error) throw error;
    if (activeUser.current === userId) await Linking.openURL(data.signedUrl);
  });
  const deleteDocument = file => {
    const target = documentTarget;
    const remove = () => runDocumentTask(async () => {
      const { error } = await supabase.storage.from(BUCKET).remove([`${documentFolder(userId, target.kind, target.id)}/${file.name}`]);
      if (error) throw error;
      await refreshDocuments(target);
    });
    if (Platform.OS === "web") { if (window.confirm("Delete this document permanently?")) void remove(); }
    else Alert.alert("Delete document", "Delete this document permanently?", [{text:"Cancel",style:"cancel"},{text:"Delete",style:"destructive",onPress:remove}]);
  };
  const openOfficial = async url => {
    try { await Linking.openURL(url); } catch (e) { Alert.alert("Unable to open website", e.message); }
  };
  const exportAllData = async () => {
    if (saveLock.current || logoutLock.current || !userId) return;
    saveLock.current = true; setSaving(true); setExporting(true); setExportError("");
    try {
      const user = await getCurrentUser();
      if (user.id !== userId) throw new Error("Session changed. Please sign in again.");
      const [allClients, allCases, allPayments] = await Promise.all([
        fetchExportRows("client_details", user.id), fetchExportRows("cases", user.id), fetchExportRows("payments", user.id)
      ]);
      const clientNames = new Map(allClients.map(row => [row.id, row.name]));
      const caseNumbers = new Map(allCases.map(row => [row.id, row.case_number]));
      const caseRows = allCases.map(row => ({ ...row, client_name: clientNames.get(row.client_id) || "" }));
      const paymentRows = allPayments.map(row => ({ ...row, client_name: clientNames.get(row.client_id) || "", case_number: caseNumbers.get(row.case_id) || "", balance: Math.max(0, Number(row.total_fee || 0) - Number(row.paid_amount || 0)) }));
      const attachments = [];
      for (const [kind, rows] of [["client", allClients], ["case", allCases]]) {
        for (const row of rows) {
          if (activeUser.current !== userId) throw new Error("Session changed.");
          const files = await listDocuments(user.id, kind, row.id);
          for (const file of files) attachments.push({ record_type: kind, record_id: row.id, record_name: kind === "client" ? row.name : row.case_number, file_name: displayFileName(file.name), size_bytes: file.metadata?.size ?? "", uploaded_at: file.created_at ?? "" });
        }
      }
      const book = XLSX.utils.book_new();
      const columns = (rows, defaults) => [...new Set([...defaults, ...rows.flatMap(row => Object.keys(row))])];
      addExportSheet(book, "Summary", [{ clients: allClients.length, cases: allCases.length, active_cases: allCases.filter(row => row.status === "Active").length, total_received: paymentRows.reduce((sum, row) => sum + Number(row.paid_amount || 0), 0), pending_fees: paymentRows.reduce((sum, row) => sum + row.balance, 0), documents: attachments.length, exported_at: new Date().toISOString() }], ["clients", "cases", "active_cases", "total_received", "pending_fees", "documents", "exported_at"]);
      const exportGroups = groupCasesByClient(allCases);
      const clientRows = allClients.map(client => ({...client, linked_case_hearings: (exportGroups.get(client.id) || []).map(c => `${c.case_number}: ${hearingLabel(c)}`).join("; ")}));
      addExportSheet(book, "Clients", clientRows, columns(clientRows, ["id", "name", "phone", "email", "address", "notes", "linked_case_hearings"]));
      addExportSheet(book, "Cases", caseRows, columns(caseRows, ["id", "case_number", "case_type", "client_id", "client_name", "court_name", "next_hearing", "status", "petitioner", "respondent", "judge_name", "notes"]));
      addExportSheet(book, "Hearings", caseRows.filter(row => row.next_hearing), ["id", "case_number", "client_name", "court_name", "next_hearing", "status", "notes"]);
      addExportSheet(book, "Fees", paymentRows, columns(paymentRows, ["id", "client_id", "client_name", "case_id", "case_number", "total_fee", "paid_amount", "balance", "payment_date", "payment_mode"]));
      const meta = user.user_metadata || {};
      addExportSheet(book, "Advocate", [{ name: meta.name, email: user.email, phone: meta.phone, office: meta.office }], ["name", "email", "phone", "office"]);
      addExportSheet(book, "Documents", attachments, ["record_type", "record_id", "record_name", "file_name", "size_bytes", "uploaded_at"]);
      if (activeUser.current !== userId) throw new Error("Session changed.");
      await saveWorkbook(book, `AdvocateDesk_${new Date().toISOString().replace(/[:.]/g, "-")}.xlsx`);
    } catch (error) { if (activeUser.current === userId) setExportError(error.message || String(error)); }
    finally { saveLock.current = false; setSaving(false); setExporting(false); }
  };

  // Find client name using client_id
  const getClientName = (clientId) => {
    const client = clients.find((c) => c.id === clientId);
    return client?.name || "Unknown Client";
  };

  // Find case number using case_id
  const getCaseNumber = (caseId) => {
    const item = cases.find((c) => c.id === caseId);
    return item?.case_number || "—";
  };

  // Reuse the same forms for creation and individual record editing.
  const openAdd = (kind) => {
    setEditing(null);
    setFormError("");
    if (kind === "client") setClientForm({ ...emptyClient });
    if (kind === "case") setCaseForm({ ...emptyCase, type: tab === "Criminal Cases" ? "Criminal" : "Civil", status: "Active" });
    if (kind === "payment") setPaymentForm({ ...emptyPayment });
    setModal(kind);
  };

  const openEdit = (kind, row) => {
    if (saving || logoutLock.current) return;
    setFormError("");
    setEditing(row);
    if (kind === "client") {
      setClientForm(Object.fromEntries(Object.keys(emptyClient).map(k => [k, String(row[k] ?? "")])));
    } else if (kind === "case") {
      setCaseForm({ number: row.case_number ?? "", type: row.case_type ?? "Civil",
        client: getClientName(row.client_id), court: row.court_name ?? "",
        next: row.next_hearing ?? "", petitioner: row.petitioner ?? "",
        respondent: row.respondent ?? "", judge: row.judge_name ?? "",
        notes: row.notes ?? "", status: row.status ?? "Active" });
    } else if (kind === "payment") {
      setPaymentForm({ client: getClientName(row.client_id),
        caseNo: row.case_id ? getCaseNumber(row.case_id) : "",
        total: String(row.total_fee ?? ""), paid: String(row.paid_amount ?? ""),
        date: row.payment_date ?? "", mode: row.payment_mode ?? "UPI" });
    } else if (kind === "profile") {
      setProfileForm({ name: row.name ?? "", phone: row.phone ?? "", office: row.office ?? "" });
    }
    setModal(kind);
  };

  const persistRecord = async (table, record, userId) => {
    if (!editing) return supabase.from(table).insert([record]).select().single();
    const { id, user_id, ...changes } = record;
    let query;
    if (table === "cases" && (changes.next_hearing ?? null) === (editing.next_hearing ?? null)) delete changes.next_hearing;
    query = supabase.from(table).update(changes).eq("id", editing.id).eq("user_id", userId);
    if (table === "cases" && Object.prototype.hasOwnProperty.call(changes, "next_hearing")) {
      query = editing.next_hearing == null ? query.is("next_hearing", null) : query.eq("next_hearing", editing.next_hearing);
    }
    return query.select().single();
  };

  const resolveClient = (name) => {
    const matches = clients.filter(c => c.name.trim().toLowerCase() === name.trim().toLowerCase());
    const original = matches.find(c => c.id === editing?.client_id);
    if (original) return original;
    if (matches.length !== 1) throw new Error(matches.length ? "Multiple clients have this name. Use a unique client name before saving." : "Client not found. Enter an existing client name.");
    return matches[0];
  };

  const profile = session?.user?.user_metadata ?? {};
  const saveProfile = async () => {
    if (saveLock.current || logoutLock.current) return;
    if (!profileForm.name.trim()) { setFormError("Enter advocate name."); return; }
    saveLock.current = true;
    setSaving(true);
    setFormError("");
    try {
      const { data, error } = await supabase.auth.updateUser({ data: {
        name: profileForm.name.trim(), phone: profileForm.phone.trim(), office: profileForm.office.trim()
      } });
      if (error) throw error;
      setSession(prev => prev ? { ...prev, user: data.user } : prev);
      setModal(""); setEditing(null);
    } catch (error) { setFormError(error.message || "Unable to update profile."); }
    finally { saveLock.current = false; setSaving(false); }
  };

  // ADD CLIENT
  const addClient = async () => {
    if (logoutLock.current || saveLock.current) return;
    setFormError("");
    if (!clientForm.name.trim() || !clientForm.phone.trim()) {
      setFormError("Enter client name and phone number.");
      return;
    }

    try {
      saveLock.current = true;
      setSaving(true);
      const user = await getCurrentUser();

      const newClient = {
        id: makeId("CL"),
        name: clientForm.name.trim(),
        phone: clientForm.phone.trim(),
        email: clientForm.email.trim() || null,
        address: clientForm.address.trim() || null,
        notes: clientForm.notes.trim() || null,
        user_id: user.id
      };

      const { data, error } = await persistRecord("client_details", newClient, user.id);

      if (error) throw error;
      requestId.current += 1; refreshingData.current = false; setLoading(false);

      setClients((prev) => editing ? prev.map(row => row.id === data.id ? data : row) : [data, ...prev]);
      setClientForm({ ...emptyClient });
      setModal("");

      setEditing(null);
    } catch (error) {
      setFormError(error.message);
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  // ADD CASE
  const addCase = async () => {
    if (logoutLock.current || saveLock.current) return;
    setFormError("");
    if (editing && modal === "case") {
      const live = cases.find(c => c.id === editing.id);
      if (live && (live.next_hearing ?? null) !== (editing.next_hearing ?? null) && caseForm.next !== (editing.next_hearing ?? "")) {
        setFormError("Hearing date changed. Use latest saved date or reopen the case before saving."); return;
      }
    }
    if (!caseForm.number.trim() || !caseForm.client.trim()) {
      setFormError("Enter case number and client name.");
      return;
    }

    try {
      saveLock.current = true;
      setSaving(true);
      const user = await getCurrentUser();

      const selectedClient = resolveClient(caseForm.client);

      if (!selectedClient) {
        throw new Error("Client not found. Please add the client first or enter the exact client name.");
      }

      const newCase = {
        id: makeId("CASE"),
        case_number: caseForm.number.trim(),
        case_type: caseForm.type.trim() || "Civil",
        client_id: selectedClient.id,
        court_name: caseForm.court.trim() || null,
        next_hearing: caseForm.next.trim() || null,
        status: caseForm.status?.trim() || "Active",
        petitioner: caseForm.petitioner.trim() || null,
        respondent: caseForm.respondent.trim() || null,
        judge_name: caseForm.judge.trim() || null,
        notes: caseForm.notes.trim() || null,
        user_id: user.id
      };

      const { data, error } = await persistRecord("cases", newCase, user.id);

      if (error) throw error;
      requestId.current += 1; refreshingData.current = false; setLoading(false);

      setCases((prev) => editing ? prev.map(row => row.id === data.id ? data : row) : [data, ...prev]);
      setCaseForm({ ...emptyCase });
      setModal("");

      setEditing(null);
    } catch (error) {
      setFormError(error.message);
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  // ADD PAYMENT
  const addPayment = async () => {
    if (logoutLock.current || saveLock.current) return;
    setFormError("");
    if (!paymentForm.client.trim() || !paymentForm.total.trim()) {
      setFormError("Enter client name and total fee.");
      return;
    }

    const total = Number(paymentForm.total);
    const paid = Number(paymentForm.paid || 0);

    if (!Number.isFinite(total) || !Number.isFinite(paid) || total < 0 || paid < 0) {
      setFormError("Enter valid payment amounts.");
      return;
    }

    if (paid > total) {
      setFormError("Paid amount cannot exceed total fee.");
      return;
    }

    try {
      saveLock.current = true;
      setSaving(true);

      const user = await getCurrentUser();

      const selectedClient = resolveClient(paymentForm.client);

      if (!selectedClient) {
        throw new Error("Client not found. Please enter an existing client name.");
      }

      let selectedCase = null;

      if (paymentForm.caseNo.trim()) {
        const matches = cases.filter(c => c.client_id === selectedClient.id && c.case_number.trim().toLowerCase() === paymentForm.caseNo.trim().toLowerCase());
        selectedCase = matches.find(c => c.id === editing?.case_id) || (matches.length === 1 ? matches[0] : null);

        if (!selectedCase) {
          throw new Error("Case number not found. Enter an existing case number.");
        }

        if (selectedCase.client_id !== selectedClient.id) {
          throw new Error("The selected case does not belong to this client.");
        }
      }

      const newPayment = {
        id: makeId("PAY"),
        client_id: selectedClient.id,
        case_id: selectedCase?.id || null,
        total_fee: total,
        paid_amount: paid,
        payment_date: paymentForm.date.trim() || new Date().toISOString().slice(0, 10),
        payment_mode: paymentForm.mode.trim() || "UPI",
        user_id: user.id
      };

      const { data, error } = await persistRecord("payments", newPayment, user.id);

      if (error) throw error;
      requestId.current += 1; refreshingData.current = false; setLoading(false);

      setPayments((prev) => editing ? prev.map(row => row.id === data.id ? data : row) : [data, ...prev]);
      setPaymentForm({ ...emptyPayment });
      setModal("");

      setEditing(null);
    } catch (error) {
      setFormError(error.message);
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  // Dashboard calculations
  const activeCases = cases.filter(
    (c) => c.status === "Active"
  ).length;

  const pending = payments.reduce(
    (sum, p) =>
      sum + Math.max(0, Number(p.total_fee || 0) - Number(p.paid_amount || 0)),
    0
  );

  const totalPaid = payments.reduce(
    (sum, p) => sum + Number(p.paid_amount || 0),
    0
  );

  const [currentDate, setCurrentDate] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setCurrentDate(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  const today = useMemo(() => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(currentDate);
    const get = type => parts.find(p => p.type === type).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }, [currentDate]);

  const todayHearings = useMemo(() => cases.filter(c =>
    c.next_hearing === today && c.status === "Active"
  ), [cases, today]);

  const upcoming = useMemo(() => {

    return [...cases]
      .filter((c) => c.next_hearing && c.next_hearing >= today)
      .sort((a, b) => a.next_hearing.localeCompare(b.next_hearing));
  }, [cases, today]);

  const nearHearings = upcoming.filter(c => {
    const days = (Date.parse(c.next_hearing) - Date.parse(today)) / 86400000;
    return c.status === "Active" && days > 0 && days <= 7;
  });
  const casesByClient = useMemo(() => groupCasesByClient(cases), [cases]);
  const casesById = useMemo(() => new Map(cases.map(c => [String(c.id), c])), [cases]);
  const editingCase = modal === "case" && editing ? casesById.get(String(editing.id)) : null;
  const hearingConflict = !!editingCase && (editingCase.next_hearing ?? "") !== (editing.next_hearing ?? "");
  // Keep untouched inputs current; never replace a user's intentional date edit.
  useEffect(() => {
    if (!hearingConflict || saving || saveLock.current || caseForm.next !== (editing.next_hearing ?? "")) return;
    setCaseForm(prev => ({ ...prev, next: editingCase.next_hearing ?? "" }));
    setEditing(prev => prev && ({ ...prev, next_hearing: editingCase.next_hearing ?? null }));
  }, [hearingConflict, editingCase, editing, caseForm.next, saving]);
  const clientCaseSummary = clientId => (casesByClient.get(clientId) || []).map(row => (
    <View key={row.id} style={s.notificationItem}>
      <Text style={s.body}>{row.case_number} · {row.status || "Active"}</Text>
      <Text style={s.date}>Next hearing: {hearingLabel(row)}</Text>
    </View>
  ));
  const filteredClients = clients.filter((c) =>
    `${c.name || ""} ${c.phone || ""}`
      .toLowerCase().includes(search.toLowerCase())
  );

  const filteredCases = cases.filter(c => (tab !== "Civil Cases" || category(c) === "civil") && (tab !== "Criminal Cases" || category(c) === "criminal") && (tab !== "Won Cases" || isWon(c))).filter((c) =>
    `${c.case_number || ""} ${getClientName(c.client_id)} ${c.case_type || ""}`
      .toLowerCase().includes(search.toLowerCase())
  );

  const money = (value) =>
    "₹" + Number(value || 0).toLocaleString("en-IN");

  // const closeModal = () => {
  //   setModal("");
  // };

  const closeModal = () => {
  if (saveLock.current) return;
  setModal("");
  setEditing(null);
  setFormError("");
};

// LOGIN SESSION CHECK
if (authLoading) {
  return (
    <SafeAreaView style={s.safe}>
      <Text style={s.empty}>Checking login session...</Text>
    </SafeAreaView>
  );
}

// SHOW LOGIN PAGE
if (!session) {
  return <AuthEntry onAuthenticated={setSession} />;
}

// SHOW DASHBOARD AFTER LOGIN
  return (
    <SafeAreaView style={s.safe}>
      <StatusBar style="dark" />

      <View style={s.header}>
        <View>
          <Text style={s.brand}>ADVOCATE DESK</Text>
          <Text style={s.subtitle}>Case & Client Management</Text>
        </View>
        {/* <View style={s.avatar}>
          <Text style={s.avatarText}>AD</Text>
        </View> */}
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Notifications, ${unreadCount} unread`} onPress={() => { setTab("Notifications"); setSearch(""); }} style={{padding:8}}>
          <Text style={s.date}>🔔 {unreadCount || ""}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[s.logoutButton, (loggingOut || saving) && { opacity: 0.5 }]}
          onPress={confirmLogout}
          disabled={loggingOut || saving}
          accessibilityRole="button"
        >
          <Text style={s.logoutText}>
            {loggingOut ? "Logging out..." : "Logout"}
          </Text>
        </TouchableOpacity>
      </View>
      {!!logoutError && (
        <Text accessibilityRole="alert" style={[s.empty, { color: "#DC2626" }]}>
          Logout failed: {logoutError}
        </Text>
      )}

      <View style={s.navWrap}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {tabs.map((t) => (
            <TouchableOpacity
              key={t}
              onPress={() => {
                setTab(t);
                setSearch("");
              }}
              style={[s.navItem, tab === t && s.navActive]}
            >
              <Text style={[s.navText, tab === t && s.navTextActive]}>
                {t}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      <ScrollView style={s.content} keyboardShouldPersistTaps="handled">
        {!!caseRefreshError && <Text accessibilityRole="alert" style={s.notificationDate}>{caseRefreshError}</Text>}
        {!!lastCaseRefresh && <Text style={s.muted}>Case information refreshed: {new Date(lastCaseRefresh).toLocaleString("en-IN", {timeZone:"Asia/Kolkata"})} (IST)</Text>}

        {/* DASHBOARD */}
        {tab === "Dashboard" && (
          <>
            <Text style={s.heading}>Good day, Advocate</Text>
            <Text style={s.muted}>Your office overview.</Text>
            {unreadCount > 0 && <View style={s.notificationCard}>
              <Text accessibilityLiveRegion="polite" style={s.notificationTitle}>🔔 {unreadCount} unread court update(s)</Text>
              <Button title="View Court Notifications" secondary onPress={() => setTab("Notifications")} />
            </View>}
            <Text style={s.currentDate}>{currentDate.toLocaleDateString("en-IN", {
              weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata"
            })}</Text>
            {!loading && (
              <View style={[s.notificationCard, todayHearings.length === 0 && s.notificationClear]}>
                <Text accessibilityRole="header" style={s.notificationTitle}>🔔 Today's Hearings ({todayHearings.length})</Text>
                {todayHearings.length === 0 ? (
                  <Text style={s.body}>No hearings scheduled for today.</Text>
                ) : todayHearings.map(c => (
                  <View key={c.id} style={s.notificationItem}>
                    <Text style={s.cardTitle}>Case: {c.case_number}</Text>
                    <Text style={s.body}>Client: {getClientName(c.client_id)}</Text>
                    <Text style={s.body}>Court: {c.court_name || "Not set"}</Text>
                    <Text style={s.notificationDate}>Hearing scheduled for today</Text>
                    <Button title="View / Edit Hearing" secondary onPress={() => openEdit("case", c)} disabled={saving || loggingOut} />
                  </View>
                ))}
              </View>
            )}

            {!loading && nearHearings.length > 0 && <View style={s.notificationCard}>
              <Text style={s.notificationTitle}>Hearings in the next 7 days ({nearHearings.length})</Text>
              {nearHearings.map(c => <Text key={c.id} style={s.body}>{c.next_hearing} · {c.case_number} · {getClientName(c.client_id)}</Text>)}
            </View>}
            <Button title="↻ Refresh All Data" secondary onPress={fetchAllData} disabled={loading || saving} />
            <Button title={syncBusy ? "Checking court dates..." : "Sync Hearing Dates from eCourts"} secondary onPress={syncTrackedCases} disabled={syncBusy || courtBusy || loading || saving || loggingOut} />
            {!!syncMessage && <Text accessibilityLiveRegion="polite" style={s.body}>{syncMessage}</Text>}
            <Button title={exporting ? "Exporting..." : "Export All Data to Excel"} onPress={exportAllData} disabled={saving || loggingOut} />
            {!!exportError && <Text accessibilityRole="alert" style={{ color: "#DC2626" }}>{exportError}</Text>}

            {loading ? (
              <Text style={s.empty}>Loading dashboard...</Text>
            ) : (
              <>
                <View style={s.statsGrid}>
                  <Stat title="Total Cases" value={cases.length} color="#3267D6" />
                  <Stat title="Active Cases" value={activeCases} color="#169B70" />
                  <Stat title="Total Clients" value={clients.length} color="#D58A19" />
                  <Stat title="Pending Fees" value={money(pending)} color="#8757C7" />
                  <Stat title="Total Payments Received" value={money(totalPaid)} color="#169B70" />
                </View>

                <View style={s.sectionHead}>
                  <Text style={s.sectionTitle}>Upcoming Hearings</Text>
                  <Text style={s.muted}>{upcoming.length} scheduled</Text>
                </View>

                {upcoming.length === 0 ? (
                  <Text style={s.empty}>No upcoming hearing dates.</Text>
                ) : (
                  upcoming.map((c) => (
                    <View key={c.id} style={s.card}>
                      <Text style={s.cardTitle}>{c.case_number}</Text>
                      <Text style={s.body}>{getClientName(c.client_id)} · {c.court_name || "Court not set"}</Text>
                      <Text style={s.date}>Hearing: {c.next_hearing}</Text>
                <Button title="Edit Hearing" secondary onPress={() => openEdit("case", c)} disabled={loggingOut || saving} />
                    </View>
                  ))
                )}
              </>
            )}
          </>
        )}

        {/* CLIENTS */}
        {tab === "Clients" && (
          <>
            <Text style={s.heading}>Clients</Text>
            <Button title="+ Add Client" onPress={() => openAdd("client")} />

            <TextInput
              style={s.search}
              value={search}
              onChangeText={setSearch}
              placeholder="Search client name or phone"
            />

            <Button title="Refresh Clients" secondary onPress={fetchAllData} disabled={loading} />

            {loading ? (
              <Text style={s.empty}>Loading clients...</Text>
            ) : filteredClients.length === 0 ? (
              <Text style={s.empty}>No clients found.</Text>
            ) : filteredClients.map((c) => (
              <View style={s.card} key={c.id}>
                <View style={s.rowBetween}>
                  <Text style={s.cardTitle}>{c.name}</Text>
                  <Text style={s.tag}>{c.id}</Text>
                </View>
                <Text style={s.body}>Phone: {c.phone || "—"}</Text>
                <Text style={s.body}>Email: {c.email || "—"}</Text>
                <Text style={s.body}>Address: {c.address || "—"}</Text>
                <Text style={s.muted}>{c.notes || ""}</Text>
                <Text style={s.sectionTitle}>Linked cases and hearing dates</Text>
                {casesByClient.get(c.id)?.length ? clientCaseSummary(c.id) : <Text style={s.muted}>No linked cases.</Text>}
                <Button title="Edit Client" secondary onPress={() => openEdit("client", c)} disabled={loggingOut || saving} />
                <Button title="Documents / Upload File" secondary onPress={() => openDocuments("client", c)} disabled={loggingOut || saving} />
              </View>
            ))}
          </>
        )}

        {/* CASES */}
        {["Cases", "Civil Cases", "Criminal Cases", "Won Cases"].includes(tab) && (
          <>
            <Text style={s.heading}>{tab === "Cases" ? "Case Management" : tab}</Text>
            {tab !== "Won Cases" && <Button title="+ Add Case" onPress={() => openAdd("case")} />}
            {tab === "Won Cases" && <Text style={s.muted}>Set a case status to Won in Edit Case to include it here.</Text>}

            <TextInput
              style={s.search}
              value={search}
              onChangeText={setSearch}
              placeholder="Search case number, client or type"
            />

            {loading ? (
              <Text style={s.empty}>Loading cases...</Text>
            ) : filteredCases.length === 0 ? (
              <Text style={s.empty}>No cases found.</Text>
            ) : filteredCases.map((c) => (
              <View style={s.card} key={c.id}>
                <View style={s.rowBetween}>
                  <Text style={s.cardTitle}>{c.case_number}</Text>
                  <Text style={s.tag}>{c.status || "Active"}</Text>
                </View>
                <Text style={s.body}>{c.case_type} · Client: {getClientName(c.client_id)}</Text>
                <Text style={s.body}>Court: {c.court_name || "—"}</Text>
                <Text style={s.body}>Petitioner: {c.petitioner || "—"}</Text>
                <Text style={s.body}>Respondent: {c.respondent || "—"}</Text>
                <Text style={s.body}>Judge: {c.judge_name || "—"}</Text>
                <Text style={s.date}>Next hearing: {c.next_hearing || "Not set"}</Text>
                <Text style={s.muted}>{c.notes || ""}</Text>
                <Button title="Edit Case" secondary onPress={() => openEdit("case", c)} disabled={loggingOut || saving} />
                <Button title="Documents / Upload File" secondary onPress={() => openDocuments("case", c)} disabled={loggingOut || saving} />
              </View>
            ))}
          </>
        )}

        {tab === "Court Orders" && <>
          <Text style={s.heading}>Court Order Library</Text>
          <Text style={s.muted}>Select a case to save and manage its court orders. Won cases are marked below.</Text>
          <TextInput style={s.search} value={search} onChangeText={setSearch} placeholder="Search case or client" />
          {loading ? <Text style={s.empty}>Loading cases...</Text> : filteredCases.length === 0 ? <Text style={s.empty}>No cases found.</Text> : filteredCases.map(c => <View key={c.id} style={s.card}>
            <Text style={s.cardTitle}>{c.case_number} {isWon(c) ? "· Won" : ""}</Text>
            <Text style={s.body}>{getClientName(c.client_id)} · {c.court_name || "Court not set"}</Text>
            <Text style={s.date}>Next hearing: {hearingLabel(c)}</Text>
            <Button title="Manage Court Orders" onPress={() => openDocuments("order", c)} disabled={saving || loggingOut} />
          </View>)}
        </>}
        {tab === "Notifications" && <>
          <Text style={s.heading}>Notifications ({unreadCount} unread)</Text>
          <Text style={s.muted}>Saved court change notifications (latest 200). Valid future hearing dates are saved automatically. Verify against the official court record.</Text>
          <Button title={syncBusy ? "Checking court cases..." : "Check eCourts Updates Now"} onPress={syncTrackedCases} disabled={syncBusy || courtBusy || loading || saving || loggingOut} />
          <Button title={autoCourtSync ? "Stop automatic checks" : "Enable automatic checks (15 min)"} secondary onPress={() => setAutoCourtSync(v => !v)} />
          <Text style={s.muted}>Automatic checks run every 15 minutes while this app is active. Provider data may be cached. Alerts are saved in Supabase; push delivery is not enabled.</Text>
          {!!syncMessage && <Text accessibilityRole="alert" style={s.body}>{syncMessage}</Text>}
          <Button title="Mark All as Read" secondary onPress={() => markCourtRead(null)} disabled={!unreadCount} />
          {alertOwner === userId && courtAlerts.map(a => <View key={a.id} style={[s.card, !a.read && {borderLeftWidth:4,borderLeftColor:"#D97706"}]}>
            <Text style={s.cardTitle}>{a.title}</Text>
            <Text style={s.body}>{a.caseNumber} · {a.cnr}</Text>
            <Text style={s.body}>{a.message}</Text>
            {casesById.has(String(a.caseId)) && <Text style={s.date}>Current saved hearing: {hearingLabel(casesById.get(String(a.caseId)))}</Text>}
            <Text style={s.muted}>{new Date(a.time).toLocaleString("en-IN", {timeZone:"Asia/Kolkata"})}</Text>
            <Button title="Mark as Read" secondary disabled={a.read} onPress={() => markCourtRead(a.id)} />
            <Button title="Verify on eCourts" secondary onPress={() => openOfficial("https://services.ecourts.gov.in/ecourtindia_v6/")} />
            {cases.some(c => c.id === a.caseId) && <Button title="Review / Edit Case" secondary disabled={saving || loggingOut} onPress={() => openEdit("case", cases.find(c => c.id === a.caseId))} />}
          </View>)}
          {alertOwner === userId && !courtAlerts.length && <Text style={s.empty}>No court change alerts detected.</Text>}
          <Text style={s.sectionTitle}>Today's and Upcoming Hearing Reminders</Text>
          {[...todayHearings, ...nearHearings].map(c => <View key={c.id} style={s.card}>
            <Text style={s.cardTitle}>{c.next_hearing === today ? "Hearing today" : "Upcoming hearing"}</Text>
            <Text style={s.body}>{c.case_number} · {getClientName(c.client_id)}</Text>
            <Text style={s.date}>{c.next_hearing}</Text>
            <Button title="View / Edit Hearing" secondary onPress={() => openEdit("case", c)} disabled={saving || loggingOut} />
          </View>)}
          {!todayHearings.length && !nearHearings.length && <Text style={s.empty}>No hearings in the next 7 days.</Text>}
        </>}
        {tab === "eCourts" && <>
          <Text style={s.heading}>eCourts Services</Text>
          <Text style={s.muted}>Search official court records and import verified case details.</Text>
          <View style={s.card}>
            <Field label="CNR number (16 characters)" value={cnr} onChangeText={v => {
              courtRequest.current += 1; setCourtBusy(false); setCourtResult(null); setCourtError("");
              setCnr(v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0,16));
            }} />
            <Button title="Open Official CNR Search" onPress={() => openOfficial("https://services.ecourts.gov.in/ecourtindia_v6/")} />
            <Text style={s.muted}>Enter the CNR on the official site and complete its verification. Then return here to import manually.</Text>
            <Button title={courtBusy ? "Fetching..." : "Fetch Case (Configured API)"} onPress={fetchCourtCase} disabled={courtBusy || syncBusy || saving || !/^[A-Z0-9]{16}$/.test(cnr)} />
            <Text style={s.muted}>Live retrieval uses the configured third-party court data API. Data may be cached; verify important dates on the official portal.</Text>
            {!!courtError && <Text accessibilityRole="alert" style={{color:"#DC2626", marginTop:8}}>{courtError}</Text>}
            {courtResult && <View style={s.notificationItem}>
              <Text style={s.cardTitle}>{courtResult.case_number}</Text>
              {[["Court",courtResult.court_name],["Case type",courtResult.case_type],["Provider hearing (lookup result)",courtResult.next_hearing],["Status",courtResult.court_case_status]].map(([label,value]) => <Text key={label} style={s.body}>{label}: {typeof value === "string" ? value : "—"}</Text>)}
              {cases.filter(c => trackedCnr(c) === courtResult.cnr_number).map(c => <Text key={c.id} style={s.date}>Saved hearing ({c.case_number}): {hearingLabel(c)}</Text>)}
            </View>}
            <Button title={courtResult ? "Review & Import Case" : "Manual Case Import"} secondary onPress={prepareCourtImport} disabled={saving || courtBusy || !/^[A-Z0-9]{16}$/.test(cnr)} />
          </View>
          <View style={s.card}>
            <Button title="High Court Services" onPress={() => openOfficial("https://hcservices.ecourts.gov.in/")} />
            <Button title="Judgment Search" onPress={() => openOfficial("https://judgments.ecourts.gov.in/")} />
            <Button title="eCourts Official Portal / Cause Lists" onPress={() => openOfficial("https://ecourts.gov.in/ecourts2.0/")} />
          </View>
          <Button title="Court Notifications / Check Updates" secondary onPress={() => setTab("Notifications")} />
          <Text style={s.sectionTitle}>Imported Court Cases</Text>
          {cases.filter(c => /CNR: [A-Z0-9]{16}/.test(c.notes || "")).map(c => <View key={c.id} style={s.card}>
            <Text style={s.cardTitle}>{c.case_number}</Text>
            <Text style={s.body}>{(c.notes || "").match(/CNR: [A-Z0-9]{16}/)?.[0]}</Text>
            <Text style={s.body}>{getClientName(c.client_id)} · {c.court_name || "—"}</Text>
            <Text style={s.date}>Next hearing: {c.next_hearing || "Not set"}</Text>
            <Button title="Edit Case / Hearing" secondary onPress={() => openEdit("case", c)} disabled={saving || loggingOut} />
            <Button title="Manage Court Orders" secondary onPress={() => openDocuments("order", c)} disabled={saving || loggingOut} />
          </View>)}
        </>}
        {tab === "Supreme Court" && <>
          <Text style={s.heading}>Supreme Court of India</Text>
          <Text style={s.muted}>Open official sources for current judgments and orders. Automatic in-app synchronisation is not configured.</Text>
          <View style={s.card}>
            <Button title="Latest Orders" onPress={() => openOfficial("https://www.sci.gov.in/latest-orders/")} />
            <Button title="Supreme Court Website" onPress={() => openOfficial("https://www.sci.gov.in/")} />
            <Button title="Judgment Research (e-SCR)" onPress={() => openOfficial("https://scr.sci.gov.in/scrsearch/")} />
          </View>
        </>}
        {tab === "Documents" && <>
          <Text style={s.heading}>Client Documents</Text>
          <TextInput style={s.search} value={search} onChangeText={setSearch} placeholder="Search client" />
          {loading ? <Text style={s.empty}>Loading clients...</Text> : filteredClients.length === 0 ? <Text style={s.empty}>No clients found.</Text> : filteredClients.map(client => <View key={client.id} style={s.card}>
            <Text style={s.cardTitle}>{client.name}</Text>
            <Button title="Client Folder" onPress={() => openDocuments("client", client)} disabled={saving || loggingOut} />
            {cases.filter(c => c.client_id === client.id).map(c => <View key={c.id} style={s.notificationItem}>
              <Text style={s.body}>{c.case_number} · {c.case_type}</Text>
              <Text style={s.date}>Next hearing: {hearingLabel(c)}</Text>
              <Button title="Case Documents" secondary onPress={() => openDocuments("case", c)} disabled={saving || loggingOut} />
              <Button title="Court Orders" secondary onPress={() => openDocuments("order", c)} disabled={saving || loggingOut} />
            </View>)}
          </View>)}
        </>}
        {/* HEARINGS */}
        {tab === "Hearings" && (
          <>
            <Text style={s.heading}>Hearing Calendar</Text>
            <Text style={s.muted}>Upcoming hearings sorted by date.</Text>

            {loading ? (
              <Text style={s.empty}>Loading hearings...</Text>
            ) : upcoming.length === 0 ? (
              <Text style={s.empty}>No upcoming hearings.</Text>
            ) : upcoming.map((c) => (
              <View style={s.card} key={c.id}>
                <Text style={s.date}>{c.next_hearing}</Text>
                <Text style={s.cardTitle}>{c.case_number}</Text>
                <Text style={s.body}>{getClientName(c.client_id)} · {c.court_name || "—"}</Text>
                <Text style={s.body}>Purpose / notes: {c.notes || "—"}</Text>
                <Button title="Edit Hearing" secondary onPress={() => openEdit("case", c)} disabled={loggingOut || saving} />
              </View>
            ))}
          </>
        )}

        {/* FEES */}
        {tab === "Fees" && (
          <>
            <Text style={s.heading}>Fees & Payments</Text>

            <View style={s.card}>
              <Text style={s.muted}>Total Pending Amount</Text>
              <Text style={s.statValue}>{money(pending)}</Text>
              <Text style={s.muted}>Total Received: {money(totalPaid)}</Text>
            </View>

            <Text style={s.sectionTitle}>Client-wise Fee Summary</Text>
            <Text style={s.muted}>Totals sum existing fee records. Edit the original record when recording further cumulative payments against the same fee.</Text>
            {!loading && clients.map(client => {
              const rows = payments.filter(p => p.client_id === client.id);
              const total = rows.reduce((sum,p) => sum + Number(p.total_fee || 0), 0);
              const paid = rows.reduce((sum,p) => sum + Number(p.paid_amount || 0), 0);
              const balance = rows.reduce((sum,p) => sum + Math.max(0, Number(p.total_fee || 0) - Number(p.paid_amount || 0)), 0);
              return <View key={client.id} style={s.card}>
                <Text style={s.cardTitle}>{client.name}</Text>
                <Text style={s.body}>Total fees: {money(total)}</Text>
                <Text style={s.body}>Paid: {money(paid)}</Text>
                <Text style={s.date}>Pending: {money(balance)}</Text>
                <Button title="Add Fee Record" secondary onPress={() => { openAdd("payment"); setPaymentForm({...emptyPayment, client:client.name}); }} disabled={saving || loggingOut} />
              </View>;
            })}
            <Button title="+ Add Payment Record" onPress={() => openAdd("payment")} />
            <Button title="Refresh Payments" secondary onPress={fetchAllData} disabled={loading} />

            {loading ? (
              <Text style={s.empty}>Loading payments...</Text>
            ) : payments.length === 0 ? (
              <Text style={s.empty}>No payment records found.</Text>
            ) : payments.map((p) => (
              <View style={s.card} key={p.id}>
                <Text style={s.cardTitle}>{getClientName(p.client_id)}</Text>
                <Text style={s.body}>Case: {getCaseNumber(p.case_id)}</Text>
                {p.case_id && casesById.has(String(p.case_id)) && <Text style={s.body}>Next hearing: {hearingLabel(casesById.get(String(p.case_id)))}</Text>}
                <Text style={s.body}>Total: {money(p.total_fee)}</Text>
                <Text style={s.body}>Paid: {money(p.paid_amount)}</Text>
                <Text style={s.date}>
                  Balance: {money(Math.max(0, Number(p.total_fee || 0) - Number(p.paid_amount || 0)))}
                </Text>
                <Text style={s.muted}>{p.payment_date || "—"} · {p.payment_mode || "—"}</Text>
                <Button title="Edit Payment" secondary onPress={() => openEdit("payment", p)} disabled={loggingOut || saving} />
              </View>
            ))}
          </>
        )}

        {/* ADVOCATE */}
        {tab === "Advocate" && (
          <>
            <Text style={s.heading}>Advocate Profile</Text>
            <View style={s.card}>
              <Text style={s.cardTitle}>{profile.name || "Advocate"}</Text>
              <Text style={s.body}>Email: {session.user.email || "—"}</Text>
              <Text style={s.body}>Phone: {profile.phone || "—"}</Text>
              <Text style={s.body}>Office: {profile.office || "—"}</Text>
              <Button title="Edit Profile" secondary onPress={() => openEdit("profile", profile)} disabled={loggingOut || saving} />
            </View>
            <View style={s.card}>
              <Text style={s.body}>Your Clients: {clients.length}</Text>
              <Text style={s.body}>Your Cases: {cases.length}</Text>
              <Text style={s.body}>Your Payments: {payments.length}</Text>
            </View>
          </>
        )}

        <View style={{ height: 30 }} />
      </ScrollView>

      <Modal visible={!!documentTarget} animationType="slide" onRequestClose={() => { if (!saveLock.current) setDocumentTarget(null); }}>
        <SafeAreaView style={s.modalSafe}>
          <View style={s.modalHeader}>
            <Text style={s.heading}>{documentTarget?.orderOnly ? "Court Orders" : "Documents"}</Text>
            <TouchableOpacity disabled={documentBusy} onPress={() => setDocumentTarget(null)}><Text style={s.close}>Close</Text></TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ padding: 18 }}>
            <Text style={s.cardTitle}>{documentTarget?.title}</Text>
            {documentTarget?.kind === "case" && casesById.has(String(documentTarget.id)) && <Text style={s.date}>Next hearing: {hearingLabel(casesById.get(String(documentTarget.id)))}</Text>}
            {documentTarget?.kind === "client" && clientCaseSummary(documentTarget.id)}
            <Text style={s.muted}>PDF, Word, Excel, JPG, PNG or TXT · 10 MB per file</Text>
            <Button title={documentBusy ? "Please wait..." : "+ Upload File"} onPress={uploadDocument} disabled={saving || loggingOut} />
            <Button title="Refresh Documents" secondary onPress={() => runDocumentTask(() => refreshDocuments(documentTarget))} disabled={saving || loggingOut} />
            {!!documentError && <Text accessibilityRole="alert" style={{ color: "#DC2626", marginTop: 12 }}>{documentError}</Text>}
            {!documentBusy && !documents.length && <Text style={s.empty}>No files uploaded for this record.</Text>}
            {documents.map(file => <View key={file.id} style={s.card}>
              <Text style={s.cardTitle}>{displayFileName(file.name)}</Text>
              <Text style={s.muted}>{file.created_at ? new Date(file.created_at).toLocaleString() : ""}</Text>
              <Button title="View File" secondary onPress={() => openDocumentFile(file)} disabled={saving || loggingOut} />
              <Button title="Download File" secondary onPress={() => downloadDocument(file)} disabled={saving || loggingOut} />
              <Button title="Delete File" secondary onPress={() => deleteDocument(file)} disabled={saving || loggingOut} />
            </View>)}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* ADD MODAL */}
      <Modal
        visible={!!modal}
        animationType="slide"
        onRequestClose={closeModal}
      >
        <SafeAreaView style={s.modalSafe}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={{ flex: 1 }}
          >
            <View style={s.modalHeader}>
              <Text style={s.heading}>
                {editing ? "Edit" : "Add"} {modal === "client" ? "Client" : modal === "case" ? "Case" : modal === "profile" ? "Profile" : "Payment"}
              </Text>
              <TouchableOpacity onPress={closeModal}>
                <Text style={s.close}>Cancel</Text>
              </TouchableOpacity>
            </View>

            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ padding: 18 }}
            >
              {!!formError && <Text accessibilityRole="alert" style={{ color: "#DC2626", marginBottom: 12 }}>{formError}</Text>}
              {modal === "profile" && (
                <>
                  <Field label="Advocate name *" value={profileForm.name} onChangeText={v => setProfileForm(prev => ({ ...prev, name: v }))} />
                  <Field label="Phone" value={profileForm.phone} onChangeText={v => setProfileForm(prev => ({ ...prev, phone: v }))} keyboardType="phone-pad" />
                  <Field label="Office address" value={profileForm.office} onChangeText={v => setProfileForm(prev => ({ ...prev, office: v }))} />
                  <Button title={saving ? "Updating..." : "Update Profile"} onPress={saveProfile} disabled={saving} />
                </>
              )}
              {modal === "client" && (
                <>
                  <Field label="Client name *" value={clientForm.name} onChangeText={(v) => setClientForm({ ...clientForm, name: v })} />
                  <Field label="Mobile number *" value={clientForm.phone} onChangeText={(v) => setClientForm({ ...clientForm, phone: v })} keyboardType="phone-pad" />
                  <Field label="Email" value={clientForm.email} onChangeText={(v) => setClientForm({ ...clientForm, email: v })} />
                  <Field label="Address" value={clientForm.address} onChangeText={(v) => setClientForm({ ...clientForm, address: v })} />
                  <Field label="Notes" value={clientForm.notes} onChangeText={(v) => setClientForm({ ...clientForm, notes: v })} />
                  {editing && clientCaseSummary(editing.id)}
                  <Button title={saving ? "Saving..." : editing ? "Update Client" : "Save Client"} onPress={addClient} disabled={saving} />
                </>
              )}

              {modal === "case" && (
                <>
                  <Text style={s.muted}>Enter an existing client name exactly as saved in Clients.</Text>
                  <Field label="Case number *" value={caseForm.number} onChangeText={(v) => setCaseForm({ ...caseForm, number: v })} />
                  <Field label="Case type" value={caseForm.type} onChangeText={(v) => setCaseForm({ ...caseForm, type: v })} />
                  <Field label="Client name *" value={caseForm.client} onChangeText={(v) => setCaseForm({ ...caseForm, client: v })} />
                  <Field label="Court name" value={caseForm.court} onChangeText={(v) => setCaseForm({ ...caseForm, court: v })} />
                  {editingCase && <Text style={s.muted}>Current saved hearing: {hearingLabel(editingCase)}</Text>}
                  {hearingConflict && caseForm.next !== (editing.next_hearing ?? "") && <View style={s.notificationCard}><Text style={s.notificationDate}>The saved date changed while you were editing. Use the latest date or reopen this case before saving your own date.</Text><Button title="Use latest saved date" secondary disabled={saving} onPress={() => {setCaseForm(prev => ({...prev,next:editingCase.next_hearing ?? ""}));setEditing(prev => ({...prev,next_hearing:editingCase.next_hearing ?? null}));}} /></View>}
                  <Field label="Next hearing (YYYY-MM-DD)" value={caseForm.next} onChangeText={(v) => setCaseForm({ ...caseForm, next: v })} />
                  <Field label="Petitioner" value={caseForm.petitioner} onChangeText={(v) => setCaseForm({ ...caseForm, petitioner: v })} />
                  <Field label="Respondent" value={caseForm.respondent} onChangeText={(v) => setCaseForm({ ...caseForm, respondent: v })} />
                  <Field label="Judge name" value={caseForm.judge} onChangeText={(v) => setCaseForm({ ...caseForm, judge: v })} />
                  <Field label="Status (Active / Won / Lost / Closed)" value={caseForm.status ?? "Active"} onChangeText={v => setCaseForm(prev => ({ ...prev, status: v }))} />
                  <Field label="Case notes" value={caseForm.notes} onChangeText={(v) => setCaseForm({ ...caseForm, notes: v })} />
                  <Button title={saving ? "Saving..." : editing ? "Update Case" : "Save Case"} onPress={addCase} disabled={saving} />
                </>
              )}

              {modal === "payment" && (
                <>
                  <Text style={s.muted}>Enter an existing client name and, optionally, an existing case number.</Text>
                  <Field label="Client name *" value={paymentForm.client} onChangeText={(v) => setPaymentForm({ ...paymentForm, client: v })} />
                  <Field label="Case number" value={paymentForm.caseNo} onChangeText={(v) => setPaymentForm({ ...paymentForm, caseNo: v })} />
                  <Field label="Total fee (₹) *" value={paymentForm.total} onChangeText={(v) => setPaymentForm({ ...paymentForm, total: v })} keyboardType="numeric" />
                  <Field label="Paid amount (₹)" value={paymentForm.paid} onChangeText={(v) => setPaymentForm({ ...paymentForm, paid: v })} keyboardType="numeric" />
                  <Field label="Payment date (YYYY-MM-DD)" value={paymentForm.date} onChangeText={(v) => setPaymentForm({ ...paymentForm, date: v })} />
                  <Field label="Payment mode" value={paymentForm.mode} onChangeText={(v) => setPaymentForm({ ...paymentForm, mode: v })} />
                  <Button title={saving ? "Saving..." : editing ? "Update Payment" : "Save Payment"} onPress={addPayment} disabled={saving} />
                </>
              )}
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  currentDate: { fontSize: 14, color: "#536078", fontWeight: "600", marginTop: 8, marginBottom: 12 },
  notificationCard: { backgroundColor: "#FFF7ED", borderColor: "#FDBA74", borderWidth: 1, borderRadius: 12, padding: 16, marginTop: 12, marginBottom: 12 },
  notificationClear: { backgroundColor: "#FFFFFF", borderColor: "#E1E6EF" },
  notificationTitle: { fontSize: 16, fontWeight: "800", color: "#9A3412" },
  notificationItem: { borderTopWidth: 1, borderTopColor: "#FED7AA", paddingTop: 12, marginTop: 12 },
  notificationDate: { color: "#B91C1C", fontSize: 13, fontWeight: "700", marginTop: 8 },
  logoutButton: {
  backgroundColor: "#FEE2E2",
  paddingHorizontal: 16,
  paddingVertical: 10,
  borderRadius: 8,
  borderWidth: 1,
  borderColor: "#FECACA",
},

logoutText: {
  color: "#DC2626",
  fontSize: 13,
  fontWeight: "700",
},
  safe: { flex: 1, backgroundColor: "#F4F6FA" },
  header: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 14, flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: "#FFFFFF" },
  brand: { fontSize: 19, fontWeight: "900", letterSpacing: 1.2, color: "#182B4D" },
  subtitle: { fontSize: 12, color: "#77839A", marginTop: 3 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: "#E6EDFC", alignItems: "center", justifyContent: "center" },
  avatarText: { fontWeight: "800", color: "#2858B8" },
  navWrap: { backgroundColor: "#FFF", paddingBottom: 10 },
  navItem: { paddingHorizontal: 14, paddingVertical: 9, marginHorizontal: 4, borderRadius: 20, backgroundColor: "#F1F3F7" },
  navActive: { backgroundColor: "#1F4F9C" },
  navText: { fontSize: 12, color: "#536078", fontWeight: "600" },
  navTextActive: { color: "#FFF" },
  content: { padding: 18 },
  heading: { fontSize: 23, fontWeight: "800", color: "#1A2A45", marginBottom: 6 },
  muted: { fontSize: 12, color: "#77839A", marginTop: 3 },
  statsGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", marginTop: 18 },
  stat: { width: "48%", backgroundColor: "#FFF", borderRadius: 12, padding: 14, marginBottom: 12, borderLeftWidth: 4, elevation: 1 },
  statValue: { fontSize: 23, fontWeight: "800", color: "#1C2E4D" },
  sectionHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 14, marginBottom: 10 },
  sectionTitle: { fontSize: 16, fontWeight: "800", color: "#263854" },
  card: { backgroundColor: "#FFF", borderRadius: 13, padding: 15, marginTop: 12, elevation: 1 },
  cardTitle: { fontSize: 16, fontWeight: "800", color: "#213451" },
  body: { fontSize: 13, color: "#526078", marginTop: 6 },
  date: { fontSize: 13, color: "#1E66B5", fontWeight: "700", marginTop: 8 },
  tag: { fontSize: 11, color: "#237A5A", backgroundColor: "#E6F6EF", paddingHorizontal: 9, paddingVertical: 5, borderRadius: 12 },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  button: { backgroundColor: "#1F4F9C", padding: 13, borderRadius: 10, alignItems: "center", marginTop: 12 },
  buttonText: { color: "#FFF", fontWeight: "800" },
  secondaryButton: { backgroundColor: "#F0F2F6", padding: 9, alignSelf: "flex-start" },
  secondaryButtonText: { color: "#536078", fontSize: 12 },
  search: { backgroundColor: "#FFF", borderRadius: 10, padding: 12, marginTop: 14, borderWidth: 1, borderColor: "#E1E6EF" },
  empty: { color: "#78849A", textAlign: "center", padding: 24 },
  field: { marginBottom: 13 },
  label: { fontSize: 12, fontWeight: "700", color: "#45536B", marginBottom: 6 },
  input: { borderWidth: 1, borderColor: "#DCE2EC", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 11, backgroundColor: "#FFF", fontSize: 14, color: "#24334D" },
  modalSafe: { flex: 1, backgroundColor: "#F4F6FA" },
  modalHeader: { padding: 18, backgroundColor: "#FFF", flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  close: { color: "#1F4F9C", fontWeight: "800" }
});