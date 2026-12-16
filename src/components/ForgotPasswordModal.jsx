import React, { useState, useEffect } from 'react';
import { sendPasswordResetEmail } from 'firebase/auth';

export default function ForgotPasswordModal({
  isOpen,
  onClose,
  onBackToLogin,
  auth,
  showToast,
  initialEmail = '',
  backLabel = '← Back to Log In',
}) {
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [sentEmail, setSentEmail] = useState('');

  useEffect(() => {
    if (isOpen) {
      setEmail(initialEmail || '');
      setErrorMessage('');
      setSentEmail('');
      setIsLoading(false);
    }
  }, [isOpen, initialEmail]);

  const handleSendResetEmail = async (e) => {
    e.preventDefault();
    setErrorMessage('');

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      const msg = 'Please enter your email address.';
      setErrorMessage(msg);
      showToast?.(msg, 'warning');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      const msg = 'Please enter a valid email address.';
      setErrorMessage(msg);
      showToast?.(msg, 'warning');
      return;
    }

    setIsLoading(true);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setSentEmail(cleanEmail);
      showToast?.(`Password reset link sent to ${cleanEmail}.`, 'success');
    } catch (err) {
      console.error('Password reset error:', err);
      const errCode = err?.code || '';
      let friendlyMsg = 'Unable to send password reset email. Please try again.';
      if (errCode === 'auth/invalid-email') {
        friendlyMsg = 'The email address format is invalid.';
      } else if (errCode === 'auth/user-not-found') {
        friendlyMsg = 'No customer account was found with that email address.';
      } else if (errCode === 'auth/too-many-requests') {
        friendlyMsg = 'Too many reset requests. Please wait a moment and try again.';
      } else if (errCode === 'auth/network-request-failed') {
        friendlyMsg = 'Network error. Please verify your internet connection.';
      }
      setErrorMessage(friendlyMsg);
      showToast?.(friendlyMsg, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-icon-badge">🔐</div>
          <h3 className="modal-title">Reset Password</h3>
          <p className="modal-subtitle">
            Enter your account email address and we'll send you a link to reset your password.
          </p>
        </div>

        {errorMessage && (
          <div
            style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              padding: '0.75rem 1rem',
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.85rem',
              marginBottom: '1rem',
              lineHeight: 1.4,
            }}
          >
            ⚠️ {errorMessage}
          </div>
        )}

        {sentEmail ? (
          <div>
            <div
              style={{
                background: '#f0fdf4',
                border: '1px solid #bbf7d0',
                color: '#166534',
                padding: '0.9rem 1rem',
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.88rem',
                marginBottom: '1.25rem',
                lineHeight: 1.5,
              }}
            >
              ✅ We've sent a password reset link to <strong>{sentEmail}</strong>. Please check your inbox (and spam folder) to set a new password.
            </div>

            <div className="modal-actions" style={{ marginTop: '1rem' }}>
              <button
                type="button"
                className="btn-modal-cancel"
                onClick={() => setSentEmail('')}
              >
                Use Another Email
              </button>
              <button
                type="button"
                className="btn-modal-primary"
                onClick={onBackToLogin || onClose}
              >
                {onBackToLogin ? backLabel.replace(/^←\s*/, '') : 'Done'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSendResetEmail} noValidate>
            <div className="form-group">
              <label className="form-label" htmlFor="forgot-password-email">
                Email Address
              </label>
              <input
                id="forgot-password-email"
                type="email"
                required
                autoFocus
                className="form-input"
                placeholder="e.g. customer@example.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errorMessage) setErrorMessage('');
                }}
                disabled={isLoading}
              />
            </div>

            <div className="modal-actions" style={{ marginTop: '1.5rem' }}>
              <button
                type="button"
                className="btn-modal-cancel"
                onClick={onClose}
                disabled={isLoading}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-modal-primary"
                disabled={isLoading}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.5rem',
                  opacity: isLoading ? 0.75 : 1,
                }}
              >
                {isLoading ? 'Sending...' : 'Send Reset Link →'}
              </button>
            </div>

            {onBackToLogin && (
              <div
                style={{
                  marginTop: '1.25rem',
                  textAlign: 'center',
                  fontSize: '0.86rem',
                  color: 'var(--text-muted)',
                }}
              >
                <button
                  type="button"
                  onClick={onBackToLogin}
                  disabled={isLoading}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent-honey)',
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  {backLabel}
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
