import React, { useState, useEffect } from 'react';
import { useCart } from '../context/CartContext';

export default function SignUpModal({
  isOpen,
  onClose,
  onSwitchToLogin,
  onForgotPassword,
  onSignUpSuccess,
}) {
  const { showToast } = useCart();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');

  // Reset form when modal opens
  useEffect(() => {
    if (isOpen) {
      setName('');
      setEmail('');
      setPhone('');
      setPassword('');
    }
  }, [isOpen]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!name.trim() || !email.trim() || !phone.trim() || !password) {
      showToast('Please fill in name, email, phone number, and password.', 'warning');
      return;
    }

    const rawPhone = phone.trim();
    const digitsOnly = rawPhone.replace(/\D/g, '');
    const tenDigit =
      digitsOnly.length === 10
        ? digitsOnly
        : digitsOnly.length === 12 && digitsOnly.startsWith('91')
          ? digitsOnly.slice(2)
          : '';

    if (!tenDigit && (digitsOnly.length < 10 || digitsOnly.length > 15)) {
      showToast('Please enter a valid 10-digit phone number.', 'warning');
      return;
    }

    if (password.length < 6) {
      showToast('Password must be at least 6 characters.', 'warning');
      return;
    }

    const normalizedPhone = tenDigit ? `+91${tenDigit}` : rawPhone;

    onSignUpSuccess({
      name: name.trim(),
      email: email.trim(),
      phone: normalizedPhone,
      password,
    });
  };

  if (!isOpen) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: '440px', width: '92%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-icon-badge">✨</div>
          <h3 className="modal-title">Create Customer Account</h3>
          <p className="modal-subtitle">
            Sign up to track orders and start shopping.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="form-row-2col">
            <div className="form-group">
              <label className="form-label" htmlFor="signup-name">
                Full Name
              </label>
              <input
                id="signup-name"
                type="text"
                required
                className="form-input"
                placeholder="e.g. John Doe"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="signup-phone">
                Phone Number
              </label>
              <input
                id="signup-phone"
                type="tel"
                required
                inputMode="tel"
                className="form-input"
                placeholder="e.g. 9876543210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="signup-email">
              Email Address
            </label>
            <input
              id="signup-email"
              type="email"
              required
              className="form-input"
              placeholder="e.g. john@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="form-group">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '0.45rem',
              }}
            >
              <label className="form-label" htmlFor="signup-password" style={{ marginBottom: 0 }}>
                Password
              </label>
              {onForgotPassword && (
                <button
                  type="button"
                  onClick={() => onForgotPassword(email.trim())}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent-honey)',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  Forgot Password?
                </button>
              )}
            </div>
            <input
              id="signup-password"
              type="password"
              required
              minLength={6}
              className="form-input"
              placeholder="At least 6 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="modal-actions" style={{ marginTop: '1.25rem' }}>
            <button type="button" className="btn-modal-cancel" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-modal-primary">
              Sign Up →
            </button>
          </div>

          <div
            style={{
              marginTop: '1.25rem',
              textAlign: 'center',
              fontSize: '0.86rem',
              color: 'var(--text-muted)',
            }}
          >
            Already have an account?{' '}
            <button
              type="button"
              onClick={onSwitchToLogin}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--accent-honey)',
                fontWeight: 700,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              Log In
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
