// ============================================
// Panvas — Sign Up Page
// ============================================

import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { motion } from 'framer-motion';
import { Link, useLocation } from 'wouter';
import { Mail, Lock, Eye, EyeOff, UserPlus, User, AlertCircle, Loader2, Check } from 'lucide-react';
import { AuthLayout } from './AuthLayout';
import { useAuthStore } from '@/stores/authStore';
import { signupSchema, type SignupInput, getPasswordStrength } from '@/lib/validation/auth';

// OAuth icons (same as LoginPage)
function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" className="flex-shrink-0">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
    </svg>
  );
}

export function SignUpPage() {
  const [, navigate] = useLocation();
  const { signUp, signInWithOAuth } = useAuthStore();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
    setError,
  } = useForm<SignupInput>({
    resolver: zodResolver(signupSchema),
    defaultValues: { fullName: '', email: '', password: '', confirmPassword: '', acceptTerms: false as any },
  });

  const passwordValue = watch('password');
  const strength = getPasswordStrength(passwordValue || '');

  const onSubmit = async (data: SignupInput) => {
    const result = await signUp(data.email, data.password, data.fullName);
    if (result.error) {
      setError('root', { message: result.error });
      return;
    }
    if (result.needsVerification) {
      navigate(`/auth/verify-email?email=${encodeURIComponent(data.email)}`);
    } else {
      navigate('/app');
    }
  };

  const handleOAuth = async (provider: 'google') => {
    setOauthLoading(provider);
    const result = await signInWithOAuth(provider);
    if (result.error) {
      setError('root', { message: result.error });
    }
    setOauthLoading(null);
  };

  return (
    <AuthLayout title="Create your account" subtitle="Start building your visual research workspace.">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {/* Root error */}
        {errors.root && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-start gap-2.5 rounded-lg bg-[#f43f5e]/8 border border-[#f43f5e]/15 p-3"
          >
            <AlertCircle size={15} className="text-[#f43f5e] flex-shrink-0 mt-0.5" />
            <p className="text-xs text-[#f43f5e]">{errors.root.message}</p>
          </motion.div>
        )}

        {/* Google OAuth */}
        <button
          type="button"
          onClick={() => handleOAuth('google')}
          disabled={!!oauthLoading}
          className="focus-ring w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-panvas-bg-secondary border border-panvas-border-default text-sm text-panvas-text-primary hover:bg-panvas-bg-hover hover:border-panvas-border-strong transition-colors disabled:opacity-50"
          aria-label="Continue with Google"
        >
          {oauthLoading === 'google' ? <Loader2 size={16} className="animate-spin" /> : <GoogleIcon />}
          <span className="font-medium">Continue with Google</span>
        </button>

        {/* Divider */}
        <div className="flex items-center gap-3 py-1">
          <div className="flex-1 h-px bg-panvas-border-subtle" />
          <span className="text-[11px] text-panvas-text-tertiary font-medium">or sign up with email</span>
          <div className="flex-1 h-px bg-panvas-border-subtle" />
        </div>

        {/* Full Name */}
        <div>
          <label htmlFor="signup-name" className="block text-xs font-medium text-[#A3A3A3] mb-1.5">
            Full name
          </label>
          <div className="relative">
            <User size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#525252]" />
            <input
              {...register('fullName')}
              type="text"
              id="signup-name"
              placeholder="Your full name"
              autoComplete="name"
              className="input-field pl-10"
              aria-invalid={!!errors.fullName}
              aria-describedby={errors.fullName ? 'signup-name-error' : undefined}
            />
          </div>
          {errors.fullName && (
            <p id="signup-name-error" className="mt-1 text-xs text-[#f43f5e]">{errors.fullName.message}</p>
          )}
        </div>

        {/* Email */}
        <div>
          <label htmlFor="signup-email" className="block text-xs font-medium text-[#A3A3A3] mb-1.5">
            Email address
          </label>
          <div className="relative">
            <Mail size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#525252]" />
            <input
              {...register('email')}
              type="email"
              id="signup-email"
              placeholder="you@example.com"
              autoComplete="email"
              className="input-field pl-10"
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? 'signup-email-error' : undefined}
            />
          </div>
          {errors.email && (
            <p id="signup-email-error" className="mt-1 text-xs text-[#f43f5e]">{errors.email.message}</p>
          )}
        </div>

        {/* Password */}
        <div>
          <label htmlFor="signup-password" className="block text-xs font-medium text-[#A3A3A3] mb-1.5">
            Password
          </label>
          <div className="relative">
            <Lock size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#525252]" />
            <input
              {...register('password')}
              type={showPassword ? 'text' : 'password'}
              id="signup-password"
              placeholder="Min. 8 characters"
              autoComplete="new-password"
              className="input-field pl-10 pr-10"
              aria-invalid={!!errors.password}
              aria-describedby="signup-password-error signup-password-strength"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#525252] hover:text-[#A3A3A3] transition-colors"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              tabIndex={-1}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          {errors.password && (
            <p id="signup-password-error" className="mt-1 text-xs text-[#f43f5e]">{errors.password.message}</p>
          )}

          {/* Password strength meter */}
          {passwordValue && passwordValue.length > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              className="mt-2 space-y-1.5"
              id="signup-password-strength"
              aria-live="polite"
            >
              <div className="flex gap-1">
                {[0, 1, 2, 3, 4].map((level) => (
                  <motion.div
                    key={level}
                    className="h-1 flex-1 rounded-full"
                    initial={{ scaleX: 0 }}
                    animate={{ 
                      scaleX: 1,
                      backgroundColor: level <= strength.score ? strength.color : 'rgba(255,255,255,0.06)',
                    }}
                    transition={{ duration: 0.2, delay: level * 0.04 }}
                    style={{ transformOrigin: 'left' }}
                  />
                ))}
              </div>
              <p className="text-[11px] font-medium" style={{ color: strength.color }}>
                {strength.label}
              </p>
            </motion.div>
          )}
        </div>

        {/* Confirm Password */}
        <div>
          <label htmlFor="signup-confirm-password" className="block text-xs font-medium text-[#A3A3A3] mb-1.5">
            Confirm password
          </label>
          <div className="relative">
            <Lock size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#525252]" />
            <input
              {...register('confirmPassword')}
              type={showConfirmPassword ? 'text' : 'password'}
              id="signup-confirm-password"
              placeholder="Repeat your password"
              autoComplete="new-password"
              className="input-field pl-10 pr-10"
              aria-invalid={!!errors.confirmPassword}
              aria-describedby={errors.confirmPassword ? 'signup-confirm-error' : undefined}
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#525252] hover:text-[#A3A3A3] transition-colors"
              aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
              tabIndex={-1}
            >
              {showConfirmPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          {errors.confirmPassword && (
            <p id="signup-confirm-error" className="mt-1 text-xs text-[#f43f5e]">{errors.confirmPassword.message}</p>
          )}
        </div>

        {/* Terms */}
        <div className="flex items-start gap-2.5 pt-1">
          <input
            {...register('acceptTerms')}
            type="checkbox"
            id="signup-terms"
            className="mt-0.5 w-4 h-4 rounded border-white/15 bg-[#121212] text-[#E8E8E8] focus:ring-[#E8E8E8]/30 focus:ring-offset-0 cursor-pointer"
            aria-invalid={!!errors.acceptTerms}
          />
          <label htmlFor="signup-terms" className="text-xs text-[#737373] cursor-pointer leading-relaxed">
            I agree to the{' '}
            <a href="#" className="text-[#A3A3A3] hover:text-[#E8E8E8] underline transition-colors">Terms of Service</a>
            {' '}and{' '}
            <a href="#" className="text-[#A3A3A3] hover:text-[#E8E8E8] underline transition-colors">Privacy Policy</a>
          </label>
        </div>
        {errors.acceptTerms && (
          <p className="text-xs text-[#f43f5e] -mt-2">{errors.acceptTerms.message}</p>
        )}

        {/* Submit */}
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#E8E8E8] text-[#0D0D0D] text-sm font-semibold hover:bg-white transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-[#E8E8E8]/40"
        >
          {isSubmitting ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <>
              <UserPlus size={15} />
              Create Account
            </>
          )}
        </button>

        {/* Login link */}
        <p className="text-center text-xs text-[#525252] pt-1">
          Already have an account?{' '}
          <Link href="/auth/login">
            <span className="text-[#A3A3A3] hover:text-[#E8E8E8] font-medium transition-colors cursor-pointer">
              Sign in
            </span>
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
