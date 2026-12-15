import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  KeyRound,
  LogOut,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  registerWithEmail,
  sendPasswordReset,
  sendVerificationEmailToCurrentUser,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
} from '../../services/authService';
import {
  joinCompanyWithInvite,
  registerCompanyAndAdmin,
} from '../../services/companyService';
import { auth, getFirebaseIntegrationStatus } from '../../services/firebaseConfig';
import { formatFirebaseError } from '../../services/firestoreError';

function BrandHeader() {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white shadow-sm">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 17L9.5 11.5L13.5 15.5L20 8"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15.5 8H20V12.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <div>
        <span className="font-display text-lg font-bold tracking-tight text-slate-900">
          SmartSales AI
        </span>
        <p className="text-xs text-slate-500">Multi-Tenant Revenue CRM</p>
      </div>
    </div>
  );
}

export function FirebaseSetupRequiredView() {
  const status = getFirebaseIntegrationStatus();

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-6">
        <BrandHeader />

        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900 leading-relaxed">
          <p className="font-semibold">Firebase Configuration Required</p>
          <p className="mt-1">
            No live Firebase configuration was detected. Add your Firebase Web SDK variables to your environment before signing in or syncing Cloud Firestore data.
          </p>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-900">Required Environment Variables</p>
          <div className="rounded-lg border border-slate-200 bg-slate-950 p-4 font-mono text-xs text-slate-200 space-y-1">
            {status.requiredEnvVars.map((envVar) => (
              <div key={envVar}>{envVar}=&quot;...&quot;</div>
            ))}
          </div>
        </div>

        <p className="text-xs text-slate-500 leading-relaxed">
          Once configured, restart the development server and reload this page to enable Firebase Authentication and multi-tenant Firestore persistence.
        </p>
      </div>
    </div>
  );
}

type AuthTab = 'login' | 'register' | 'reset';

export function AuthPortalView({
  connectionError,
}: {
  connectionError?: string | null;
}) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await signInWithEmail(email, password);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      setError('Full name is required.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await registerWithEmail(email, password, fullName);
      setNotice(
        'Account created. Check your inbox for the verification email to unlock workspace initialization.'
      );
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Enter your account email address first.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await sendPasswordReset(email);
      setNotice(
        `Password reset instructions sent to ${email.trim()}. Check your spam folder if it does not arrive within a minute.`
      );
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left dark-navy brand panel */}
      <div className="hidden lg:flex lg:w-[440px] xl:w-[480px] shrink-0 flex-col justify-between bg-[#0B1324] text-slate-100 p-10">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 17L9.5 11.5L13.5 15.5L20 8"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M15.5 8H20V12.5"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <span className="font-display text-lg font-bold tracking-tight text-white">
            SmartSales AI
          </span>
        </div>

        <div className="space-y-6">
          <h1 className="font-display text-3xl font-bold tracking-tight text-white leading-tight">
            Enterprise lead management built for multi-team revenue clarity.
          </h1>
          <p className="text-sm text-slate-300 leading-relaxed">
            Isolate company workspaces, enforce role-based access across managers and sales representatives, and track every customer touchpoint in real time.
          </p>
          <div className="space-y-3 border-t border-slate-800 pt-6 text-xs text-slate-300">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-4 w-4 text-blue-400 shrink-0" />
              <span>Tenant-isolated Cloud Firestore workspaces</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Users className="h-4 w-4 text-blue-400 shrink-0" />
              <span>Role-based permissions for Admins, Managers, and Reps</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Building2 className="h-4 w-4 text-blue-400 shrink-0" />
              <span>Atomic company onboarding and invite workflows</span>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-400">
          Secured by Firebase Authentication &amp; Cloud Firestore Rules
        </p>
      </div>

      {/* Right Auth Card */}
      <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-md space-y-6">
          <div className="lg:hidden">
            <BrandHeader />
          </div>

          {connectionError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
              <span>{connectionError}</span>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xs space-y-6">
            {/* Mode Switcher */}
            <div className="grid grid-cols-3 rounded-lg border border-slate-200 bg-slate-50 p-1">
              {(
                [
                  { id: 'login', label: 'Sign In' },
                  { id: 'register', label: 'Register' },
                  { id: 'reset', label: 'Reset' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setError(null);
                    setNotice(null);
                  }}
                  className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                    tab === item.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                {tab === 'login'
                  ? 'Sign in to your workspace'
                  : tab === 'register'
                    ? 'Create your CRM account'
                    : 'Reset your password'}
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {tab === 'login'
                  ? 'Enter your credentials to access your company CRM.'
                  : tab === 'register'
                    ? 'Verify your email after registration to initialize or join a company.'
                    : 'We will email you a secure password reset link.'}
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
              >
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {notice && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
                <span>{notice}</span>
              </div>
            )}

            {tab === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Work Email
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="login-password" className="block text-xs font-medium text-slate-700">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('reset');
                        setError(null);
                      }}
                      className="text-xs font-medium text-blue-600 hover:text-blue-700"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
                >
                  {busy ? 'Signing in...' : 'Sign In'}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            )}

            {tab === 'register' && (
              <form onSubmit={handleRegister} className="space-y-4">
                <div>
                  <label htmlFor="reg-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    id="reg-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Claire Mercer"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                  />
                </div>
                <div>
                  <label htmlFor="reg-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Work Email
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                  />
                </div>
                <div>
                  <label htmlFor="reg-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password (min 6 characters)
                  </label>
                  <input
                    id="reg-password"
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
                >
                  {busy ? 'Creating account...' : 'Create Account'}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            )}

            {tab === 'reset' && (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div>
                  <label htmlFor="reset-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Account Email
                  </label>
                  <input
                    id="reset-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.com"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
                >
                  <KeyRound className="h-4 w-4" />
                  {busy ? 'Sending email...' : 'Send Password Reset Email'}
                </button>
              </form>
            )}

            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-white px-2.5 text-slate-400">or continue with</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={busy}
              className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              Continue with Google
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function EmailVerificationView({
  user,
  onRefreshStatus,
}: {
  user: User;
  onRefreshStatus: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const onFocus = () => {
      onRefreshStatus().catch(() => {
        // Silent background check on tab focus
      });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [onRefreshStatus]);

  const handleResend = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await sendVerificationEmailToCurrentUser();
      setNotice(`Verification link re-sent to ${user.email}.`);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCheckVerified = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await onRefreshStatus();
      if (!auth?.currentUser?.emailVerified) {
        setError(
          'Your email is not verified yet. Open the verification link in your inbox, then click again.'
        );
      }
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xs space-y-5">
        <BrandHeader />

        <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50/70 p-4">
          <MailCheck className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-700 leading-relaxed">
            <p className="font-semibold text-slate-900">Verify your email address</p>
            <p className="mt-1">
              We sent a verification link to <strong className="text-slate-900">{user.email}</strong>.
              Firestore security rules require a verified email before creating or accessing company records.
            </p>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
            {notice}
          </div>
        )}

        <div className="space-y-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleCheckVerified}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className="h-4 w-4" />
            {busy ? 'Checking...' : "I've Verified My Email"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={handleResend}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Resend Verification Email
          </button>

          <button
            type="button"
            onClick={() => signOutUser()}
            className="flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}

export function CompanyOnboardingView({
  user,
  onCompleted,
}: {
  user: User;
  onCompleted: () => Promise<void>;
}) {
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [fullName, setFullName] = useState(user.displayName ?? '');
  const [companyName, setCompanyName] = useState('');
  const [companyDomain, setCompanyDomain] = useState('');
  const [joinCompanyId, setJoinCompanyId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!fullName && user.displayName) {
      setFullName(user.displayName);
    }
  }, [user.displayName, fullName]);

  const handleCreateCompany = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !companyName.trim()) {
      setError('Your full name and company name are required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await registerCompanyAndAdmin({
        uid: user.uid,
        email: user.email ?? '',
        fullName,
        companyName,
        companyDomain,
      });
      await onCompleted();
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleJoinCompany = async (e: FormEvent) => {
    e.preventDefault();
    if (!joinCompanyId.trim()) {
      setError('Enter the Company ID shared by your workspace administrator.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await joinCompanyWithInvite({
        uid: user.uid,
        email: user.email ?? '',
        fullName: fullName.trim() || (user.displayName ?? 'Team Member'),
        companyId: joinCompanyId,
      });
      await onCompleted();
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xs space-y-6">
        <div className="flex items-start justify-between gap-4">
          <BrandHeader />
          <button
            type="button"
            onClick={() => signOutUser()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>

        <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-50 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('create');
              setError(null);
            }}
            className={`rounded-md py-2 text-xs font-medium transition-colors ${
              mode === 'create'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Register New Company
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('join');
              setError(null);
            }}
            className={`rounded-md py-2 text-xs font-medium transition-colors ${
              mode === 'join'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Join Invited Company
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {mode === 'create' ? (
          <form onSubmit={handleCreateCompany} className="space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">
              This initializes your isolated company workspace, registers you as the first{' '}
              <strong className="text-slate-900">Company Admin</strong>, and provisions workspace settings atomically.
            </p>
            <div>
              <label htmlFor="ob-name" className="block text-xs font-medium text-slate-700 mb-1">
                Your Full Name *
              </label>
              <input
                id="ob-name"
                type="text"
                required
                maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Claire Mercer"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="ob-company" className="block text-xs font-medium text-slate-700 mb-1">
                Company Name *
              </label>
              <input
                id="ob-company"
                type="text"
                required
                maxLength={120}
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="e.g. Acme Revenue Corp"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="ob-domain" className="block text-xs font-medium text-slate-700 mb-1">
                Company Domain (optional)
              </label>
              <input
                id="ob-domain"
                type="text"
                maxLength={120}
                value={companyDomain}
                onChange={(e) => setCompanyDomain(e.target.value)}
                placeholder="e.g. acmerevenue.com"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {busy ? 'Initializing workspace...' : 'Initialize Company Workspace'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleJoinCompany} className="space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">
              Signed in as <strong className="text-slate-900">{user.email}</strong>. Enter the Company ID where a Company Admin or Sales Manager invited this email address.
            </p>
            <div>
              <label htmlFor="join-name" className="block text-xs font-medium text-slate-700 mb-1">
                Your Full Name
              </label>
              <input
                id="join-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Marcus Vance"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="join-cid" className="block text-xs font-medium text-slate-700 mb-1">
                Company ID *
              </label>
              <input
                id="join-cid"
                type="text"
                required
                value={joinCompanyId}
                onChange={(e) => setJoinCompanyId(e.target.value)}
                placeholder="e.g. comp_acme_x9k2a1"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {busy ? 'Joining company...' : 'Accept Invite & Join Workspace'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
