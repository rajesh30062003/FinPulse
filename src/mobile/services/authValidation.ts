const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateLoginForm(email: string, password: string): string | null {
  if (!EMAIL_REGEX.test(email.trim())) {
    return 'Please enter a valid email address.';
  }
  if (!password || password.length < 6) {
    return 'Password must be at least 6 characters.';
  }
  return null;
}

export function validateRegisterForm(
  name: string,
  email: string,
  password: string,
  confirmPassword: string
): string | null {
  if (name.trim().length < 2) {
    return 'Full name must be at least 2 characters.';
  }
  if (!EMAIL_REGEX.test(email.trim())) {
    return 'Please enter a valid email address.';
  }
  if (password.length < 6) {
    return 'Password must be at least 6 characters.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }
  return null;
}

export function validateForgotPasswordEmail(email: string): string | null {
  if (!EMAIL_REGEX.test(email.trim())) {
    return 'Please enter a valid email address.';
  }
  return null;
}

export function validateResetPasswordForm(
  otp: string,
  newPassword: string,
  confirmNewPassword: string
): string | null {
  if (!/^\d{6}$/.test(otp.trim())) {
    return 'Enter the 6-digit recovery code.';
  }
  if (newPassword.length < 6) {
    return 'New password must be at least 6 characters.';
  }
  if (newPassword !== confirmNewPassword) {
    return 'New passwords do not match.';
  }
  return null;
}

export function validateOtpCode(otp: string): string | null {
  if (!/^\d{6}$/.test(otp.trim())) {
    return 'Enter the 6-digit verification code sent to your email.';
  }
  return null;
}
