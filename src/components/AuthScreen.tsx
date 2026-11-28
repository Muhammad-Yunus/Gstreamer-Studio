import React, { useState } from 'react';
import { Eye, EyeOff, ArrowRight, Lock, Mail, User as UserIcon } from 'lucide-react';
import { StudioLogoEmblem } from './IsometricIcons.tsx';
import type { User } from '../types/pipeline.ts';

interface AuthScreenProps {
  hasExistingUsers: boolean;
  onAuthenticated: (user: User, token: string) => void;
}

export function AuthScreen({ hasExistingUsers, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>(hasExistingUsers ? 'login' : 'register');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body = mode === 'login' ? { email, password } : { email, name, password };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'GstremerStudio',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Authentication failed');
        return;
      }
      onAuthenticated(data.user, data.token);
    } catch {
      setError('Unable to reach GstremerStudio backend server.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen w-full studio-backdrop flex items-center justify-center p-4">
      <div className="w-full max-w-[440px] studio-shell rounded-[22px] border border-white/25 p-7 md:p-8">
        <div className="flex items-center gap-3 mb-6">
          <StudioLogoEmblem className="w-9 h-9 shrink-0" />
          <div>
            <h1 className="text-[20px] font-semibold tracking-tight text-white">GstremerStudio</h1>
            <p className="text-[12.5px] text-white/70">
              Visual RTSP, YOLO &amp; OpenCV.js Pipeline Studio
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 p-1 rounded-[14px] bg-white/[0.11] border border-white/[0.15] mb-6">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`py-2 text-[13px] rounded-[10px] transition-all whitespace-nowrap ${
              mode === 'login'
                ? 'bg-white/[0.72] text-slate-900 font-semibold shadow-sm'
                : 'text-white/85 hover:text-white font-medium'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`py-2 text-[13px] rounded-[10px] transition-all whitespace-nowrap ${
              mode === 'register'
                ? 'bg-white/[0.72] text-slate-900 font-semibold shadow-sm'
                : 'text-white/85 hover:text-white font-medium'
            }`}
          >
            Create account
          </button>
        </div>

        {!hasExistingUsers && mode === 'register' && (
          <div className="mb-4 rounded-[12px] bg-[#67c3ff]/15 border border-[#67c3ff]/35 px-3.5 py-2.5 text-[12px] text-white/90">
            First-run workspace setup: register your primary operator account to initialize PostgreSQL pipelines and ingest API keys.
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-[12px] bg-rose-500/20 border border-rose-300/40 px-3.5 py-2.5 text-[12.5px] text-rose-100">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div>
              <label className="block text-[12px] font-medium text-white/80 mb-1.5">
                Operator Name
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-white/55 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full rounded-[11px] bg-white/[0.13] border border-white/[0.18] pl-10 pr-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[12px] font-medium text-white/80 mb-1.5">
              Work Email
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-white/55 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@studio.local"
                className="w-full rounded-[11px] bg-white/[0.13] border border-white/[0.18] pl-10 pr-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-white/80 mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-white/55 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full rounded-[11px] bg-white/[0.13] border border-white/[0.18] pl-10 pr-10 py-2.5 text-[13.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#67c3ff]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label="Toggle password visibility"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-white/60 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full mt-2 rounded-[12px] bg-[#60b0fb] hover:bg-[#4da3f5] disabled:opacity-60 text-slate-950 font-semibold text-[13.5px] py-2.5 px-4 flex items-center justify-center gap-2 transition-colors shadow-md cursor-pointer"
          >
            <span>
              {submitting
                ? 'Authenticating...'
                : mode === 'login'
                ? 'Sign in to Studio'
                : 'Create Studio Account'}
            </span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
