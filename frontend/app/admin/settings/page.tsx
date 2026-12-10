"use client";
/**
 * Account Settings — laid out like the reference: a settings menu on the left,
 * then "My Profile" (photo + name) and "Account Security" (email + password).
 * Only things the system really does are shown: photo, name, email, password.
 */
import { useRef, useState } from "react";
import Link from "next/link";
import { useAuthStore } from "@/stores";
import { api, uploadsApi } from "@/lib/api";
import toast from "react-hot-toast";
import { Eye, EyeOff, Loader2, Plus, Settings as Cog, Tags, Users, GitBranch, Sun, Moon, Monitor, Check } from "lucide-react";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { openCookieSettings } from "@/lib/cookieConsent";

const field = "w-full rounded-lg border border-[#e3e5e8] bg-white px-3.5 py-2.5 text-sm text-[#14151a] outline-none placeholder:text-[#a0a4ab] focus:border-[#14151a] focus:ring-2 focus:ring-[#14151a]/10 disabled:bg-[#f7f7f8] disabled:text-[#b4b8be]";
const label = "mb-1.5 block text-[13px] font-medium text-[#14151a]";
const ghostBtn = "rounded-lg border border-[#e3e5e8] bg-white px-4 py-2 text-[13px] font-semibold text-[#14151a] transition hover:bg-[#f4f5f6] disabled:opacity-50";
const darkBtn = "flex items-center gap-1.5 rounded-lg bg-[#14151a] px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-black disabled:opacity-50";

function errText(err: any, fallback: string) {
    return (err?.response?.data?.detail || err?.response?.data?.message) || fallback;
}

function PasswordField({ id, value, onChange, placeholder }: { id: string; value: string; onChange: (v: string) => void; placeholder: string }) {
    const [show, setShow] = useState(false);
    return (
        <div className="relative">
            <input id={id} type={show ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={`${field} pr-10`} />
            <button type="button" tabIndex={-1} onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9ca0a8] hover:text-[#14151a]">
                {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
        </div>
    );
}

export default function AdminSettingsPage() {
    const { user, setUser } = useAuthStore();
    const fileRef = useRef<HTMLInputElement>(null);
    const theme = useTheme();

    const parts = (user?.full_name ?? "").trim().split(/\s+/);
    const [first, setFirst] = useState(parts[0] ?? "");
    const [last, setLast] = useState(parts.slice(1).join(" "));
    const [savingName, setSavingName] = useState(false);
    const [photoBusy, setPhotoBusy] = useState(false);

    const [editEmail, setEditEmail] = useState(false);
    const [email, setEmail] = useState("");
    const [savingEmail, setSavingEmail] = useState(false);

    const [editPw, setEditPw] = useState(false);
    const [cur, setCur] = useState("");
    const [next, setNext] = useState("");
    const [confirm, setConfirm] = useState("");
    const [savingPw, setSavingPw] = useState(false);

    const role = user?.role ?? "";
    const fullNow = `${first.trim()} ${last.trim()}`.trim();
    const nameChanged = !!user && fullNow !== user.full_name && first.trim().length > 0;

    // Keep the stored tokens as they are; only the profile changes.
    const applyUser = (u: any) => {
        const a = localStorage.getItem("access_token") ?? "";
        const r = localStorage.getItem("refresh_token") ?? "";
        setUser({ ...(user as any), ...u }, a, r);
    };

    async function saveName() {
        setSavingName(true);
        try {
            const res = await api.patch("/auth/me", { full_name: fullNow });
            applyUser(res.data);
            toast.success("Name updated");
        } catch (e: any) { toast.error(errText(e, "Couldn't update your name")); }
        finally { setSavingName(false); }
    }

    async function changePhoto(file?: File | null) {
        if (!file) return;
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) { toast.error("Please choose a PNG, JPEG or WEBP image"); return; }
        if (file.size > 2 * 1024 * 1024) { toast.error("The image must be under 2MB"); return; }
        setPhotoBusy(true);
        try {
            const up = await uploadsApi.image(file, "avatars");
            const res = await api.patch("/auth/me", { avatar_url: up.data.url });
            applyUser(res.data);
            toast.success("Photo updated");
        } catch (e: any) { toast.error(errText(e, "Couldn't upload that photo")); }
        finally { setPhotoBusy(false); if (fileRef.current) fileRef.current.value = ""; }
    }

    async function removePhoto() {
        setPhotoBusy(true);
        try {
            const res = await api.patch("/auth/me", { avatar_url: null });
            applyUser({ ...res.data, avatar_url: null });
            toast.success("Photo removed");
        } catch (e: any) { toast.error(errText(e, "Couldn't remove the photo")); }
        finally { setPhotoBusy(false); }
    }

    async function saveEmail() {
        if (!/^\S+@\S+\.\S+$/.test(email.trim())) { toast.error("Enter a valid email address"); return; }
        setSavingEmail(true);
        try {
            const res = await api.patch("/auth/me/contact", { email: email.trim() });
            applyUser(res.data);
            toast.success("Email updated");
            setEditEmail(false); setEmail("");
        } catch (e: any) { toast.error(errText(e, "Couldn't update your email")); }
        finally { setSavingEmail(false); }
    }

    async function savePassword() {
        if (!cur || !next || !confirm) { toast.error("Please fill in all password fields"); return; }
        if (next !== confirm) { toast.error("New passwords don't match"); return; }
        if (next.length < 8) { toast.error("Password must be at least 8 characters"); return; }
        setSavingPw(true);
        try {
            await api.post("/auth/me/change-password", { current_password: cur, new_password: next });
            toast.success("Password changed successfully");
            setCur(""); setNext(""); setConfirm(""); setEditPw(false);
            // Re-store the tokens so this session stays signed in.
            if (user) applyUser({});
        } catch (e: any) { toast.error(errText(e, "Failed to change password")); }
        finally { setSavingPw(false); }
    }

    const workspace = [
        { href: "/admin/categories", label: "Categories", icon: Tags, roles: ["super_admin", "director", "secretary"] },
        { href: "/admin/users", label: "Members", icon: Users, roles: ["super_admin", "director"] },
        { href: "/admin/branches", label: "Branches", icon: GitBranch, roles: ["super_admin"] },
    ].filter((i) => i.roles.includes(role));

    return (
        <div className="mx-auto max-w-[1100px] pb-10">
            <div className="overflow-hidden rounded-[22px] bg-white shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                <div className="border-b border-[#eceef0] px-6 py-5 sm:px-8">
                    <h1 className="text-[22px] font-semibold text-[#14151a]">Account Settings</h1>
                </div>
                <div className="flex flex-col md:flex-row">
                    {/* Settings menu */}
                    <aside className="shrink-0 border-b border-[#eceef0] px-4 py-5 md:w-[230px] md:border-b-0 md:border-r">
                        <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-[#a0a4ab]">General settings</p>
                        <nav className="mt-2 flex gap-1 md:flex-col" aria-label="Settings">
                            <span className="flex items-center gap-2.5 rounded-lg bg-[#f1f2f4] px-3 py-2 text-sm font-medium text-[#14151a]" aria-current="page">
                                <Cog size={15} /> Account
                            </span>
                        </nav>
                        {workspace.length > 0 && (
                            <>
                                <p className="mt-5 px-3 text-[10px] font-semibold uppercase tracking-wider text-[#a0a4ab]">Workspace settings</p>
                                <nav className="mt-2 flex flex-wrap gap-1 md:flex-col" aria-label="Workspace">
                                    {workspace.map(({ href, label: l, icon: Icon }) => (
                                        <Link key={href} href={href} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-[#4b5058] transition hover:bg-[#f7f7f8]">
                                            <Icon size={15} /> {l}
                                        </Link>
                                    ))}
                                </nav>
                            </>
                        )}
                    </aside>

                    {/* Content */}
                    <div className="min-w-0 flex-1 space-y-8 px-6 py-6 sm:px-8">
                        {/* My Profile */}
                        <section>
                            <h2 className="border-b border-[#eceef0] pb-3 text-[17px] font-semibold text-[#14151a]">My Profile</h2>
                            <div className="mt-5 flex flex-wrap items-center gap-4">
                                {user?.avatar_url ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={user.avatar_url} alt="Your photo" className="h-16 w-16 rounded-full object-cover" />
                                ) : (
                                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#14151a] text-xl font-semibold text-white">
                                        {(user?.full_name?.[0] ?? "A").toUpperCase()}
                                    </span>
                                )}
                                <div className="flex flex-wrap items-center gap-2">
                                    <button onClick={() => fileRef.current?.click()} disabled={photoBusy} className={darkBtn}>
                                        {photoBusy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Change Image
                                    </button>
                                    <button onClick={removePhoto} disabled={photoBusy || !user?.avatar_url} className={ghostBtn}>Remove Image</button>
                                    <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => changePhoto(e.target.files?.[0])} />
                                </div>
                            </div>
                            <p className="mt-2 text-[11px] text-[#9ca0a8]">We support PNG, JPEG and WEBP images under 2MB</p>

                            <div className="mt-5 grid gap-4 sm:grid-cols-2">
                                <div>
                                    <label htmlFor="first" className={label}>First Name</label>
                                    <input id="first" value={first} onChange={(e) => setFirst(e.target.value)} className={field} />
                                </div>
                                <div>
                                    <label htmlFor="last" className={label}>Last Name</label>
                                    <input id="last" value={last} onChange={(e) => setLast(e.target.value)} className={field} />
                                </div>
                            </div>
                            {nameChanged && (
                                <div className="mt-3 flex gap-2">
                                    <button onClick={saveName} disabled={savingName} className={darkBtn}>
                                        {savingName && <Loader2 size={14} className="animate-spin" />} Save changes
                                    </button>
                                    <button onClick={() => { setFirst(parts[0] ?? ""); setLast(parts.slice(1).join(" ")); }} className={ghostBtn}>Cancel</button>
                                </div>
                            )}
                            <p className="mt-3 text-xs text-[#9ca0a8]">
                                Signed in as <span className="font-medium text-[#4b5058]">{user?.full_name}</span> · <span className="capitalize">{role.replace(/_/g, " ")}</span>
                            </p>
                        </section>

                        {/* Account Security */}
                        <section>
                            <h2 className="border-b border-[#eceef0] pb-3 text-[17px] font-semibold text-[#14151a]">Account Security</h2>

                            <div className="mt-5 flex flex-wrap items-end gap-3">
                                <div className="min-w-[220px] flex-1">
                                    <label htmlFor="email" className={label}>Email</label>
                                    {editEmail ? (
                                        <input id="email" type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" className={field}
                                            onKeyDown={(e) => { if (e.key === "Enter") saveEmail(); if (e.key === "Escape") setEditEmail(false); }} />
                                    ) : (
                                        <input id="email" value={user?.email ?? "No email on this account"} disabled className={field} />
                                    )}
                                </div>
                                {editEmail ? (
                                    <div className="flex gap-2">
                                        <button onClick={saveEmail} disabled={savingEmail} className={darkBtn}>
                                            {savingEmail && <Loader2 size={14} className="animate-spin" />} Save
                                        </button>
                                        <button onClick={() => { setEditEmail(false); setEmail(""); }} className={ghostBtn}>Cancel</button>
                                    </div>
                                ) : (
                                    <button onClick={() => { setEditEmail(true); setEmail(user?.email ?? ""); }} className={ghostBtn}>Change email</button>
                                )}
                            </div>

                            <div className="mt-5">
                                <div className="flex flex-wrap items-end gap-3">
                                    <div className="min-w-[220px] flex-1">
                                        <label htmlFor="pw" className={label}>Password</label>
                                        <input id="pw" value="••••••••••••" disabled className={field} />
                                    </div>
                                    {!editPw && <button onClick={() => setEditPw(true)} className={ghostBtn}>Change password</button>}
                                </div>
                                {editPw && (
                                    <div className="mt-4 space-y-3 rounded-xl bg-[#f7f7f8] p-4">
                                        <div>
                                            <label htmlFor="cur" className={label}>Current password</label>
                                            <PasswordField id="cur" value={cur} onChange={setCur} placeholder="••••••••" />
                                        </div>
                                        <div className="grid gap-3 sm:grid-cols-2">
                                            <div>
                                                <label htmlFor="new" className={label}>New password</label>
                                                <PasswordField id="new" value={next} onChange={setNext} placeholder="Min. 8 characters" />
                                            </div>
                                            <div>
                                                <label htmlFor="conf" className={label}>Confirm new password</label>
                                                <PasswordField id="conf" value={confirm} onChange={setConfirm} placeholder="Repeat new password" />
                                            </div>
                                        </div>
                                        <div className="flex gap-2 pt-1">
                                            <button onClick={savePassword} disabled={savingPw} className={darkBtn}>
                                                {savingPw && <Loader2 size={14} className="animate-spin" />} Update password
                                            </button>
                                            <button onClick={() => { setEditPw(false); setCur(""); setNext(""); setConfirm(""); }} className={ghostBtn}>Cancel</button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </section>

                        {/* Appearance */}
                        <section>
                            <h2 className="border-b border-[#eceef0] pb-3 text-[17px] font-semibold text-[#14151a]">Appearance</h2>
                            <p className="mt-3 text-[13px] text-[#6b7078]">
                                Choose how the system looks. <b>System</b> follows your device and switches by itself between light and dark.
                            </p>
                            <div className="mt-4 grid gap-3 sm:grid-cols-3">
                                {([
                                    ["light", "Light", Sun, "Bright and clean"],
                                    ["dark", "Dark", Moon, "Easy on the eyes at night"],
                                    ["system", "System", Monitor, "Match my device"],
                                ] as [ThemeChoice, string, React.ElementType, string][]).map(([key, name, Icon, hint]) => {
                                    const on = theme.choice === key;
                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            onClick={() => { theme.setChoice(key); toast.success(`${name} theme on`); }}
                                            aria-pressed={on}
                                            className={`relative flex items-center gap-3 rounded-xl border px-4 py-3.5 text-left transition ${on ? "border-[#ff3d00] bg-[#ff3d00]/5" : "border-[#e3e5e8] hover:bg-[#f4f5f6]"}`}
                                        >
                                            <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${on ? "bg-[#ff3d00] text-white" : "bg-[#f1f2f4] text-[#6b7078]"}`}><Icon size={17} /></span>
                                            <span className="min-w-0">
                                                <span className="block text-sm font-semibold text-[#14151a]">{name}</span>
                                                <span className="block truncate text-xs text-[#6b7078]">{hint}</span>
                                            </span>
                                            {on && <Check size={16} className="absolute right-3 top-3 text-[#ff3d00]" />}
                                        </button>
                                    );
                                })}
                            </div>
                            {theme.choice === "system" && (
                                <p className="mt-2 text-xs text-[#6b7078]">Your device is currently set to <b>{theme.resolved}</b>.</p>
                            )}
                        </section>

                        <section>
                            <h2 className="border-b border-[#eceef0] pb-3 text-[17px] font-semibold text-[#14151a]">Cookies</h2>
                            <p className="mt-3 text-[13px] text-[#6b7078]">
                                You are asked about cookies once. You can change your answer here at any time.{" "}
                                <Link href="/privacy" className="font-semibold underline underline-offset-2">What is stored</Link>
                            </p>
                            <button type="button" onClick={openCookieSettings} className="mt-3 rounded-xl border border-[#e3e5e8] px-4 py-2.5 text-sm font-semibold text-[#14151a]">
                                Cookie settings
                            </button>
                        </section>
                    </div>
                </div>
            </div>
        </div>
    );
}
