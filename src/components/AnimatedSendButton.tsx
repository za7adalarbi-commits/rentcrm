/*
From Uiverse.io by marcelodolza - https://uiverse.io/marcelodolza/fat-zebra-11
MIT License, Copyright (c) marcelodolza (Marcelo Dolza)
*/
import React from 'react';
import styles from './AnimatedSendButton.module.css';

export type AnimatedSendButtonState = 'idle' | 'loading' | 'sent' | 'error' | 'disabled';
export type AnimatedSendButtonSize = 'sm' | 'md' | 'lg';

export interface AnimatedSendButtonProps {
  label?: string;
  loadingLabel?: string;
  sentLabel?: string;
  errorLabel?: string;
  state?: AnimatedSendButtonState;
  size?: AnimatedSendButtonSize;
  dir?: 'rtl' | 'ltr';
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  className?: string;
  id?: string;
  title?: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  testId?: string;
}

export function AnimatedSendButton({
  label = 'إرسال',
  loadingLabel = 'جاري التنفيذ...',
  sentLabel = 'تم الإرسال',
  errorLabel = 'إعادة المحاولة',
  state = 'idle',
  size = 'md',
  dir = 'rtl',
  type = 'button',
  disabled = false,
  className = '',
  id,
  title,
  onClick,
  testId,
}: AnimatedSendButtonProps) {
  const isLoading = state === 'loading';
  const isSent = state === 'sent';
  const isError = state === 'error';
  const isDisabled = disabled || state === 'disabled' || isLoading;
  const isRtl = dir === 'rtl';

  const sizeCls =
    size === 'sm' ? styles.sizeSm : size === 'lg' ? styles.sizeLg : styles.sizeMd;

  const stateCls = isLoading
    ? styles.isLoading
    : isSent
      ? styles.isSent
      : isError
        ? styles.isError
        : '';

  const text = isLoading
    ? loadingLabel
    : isSent
      ? sentLabel
      : isError
        ? errorLabel
        : label;

  return (
    <button
      id={id}
      type={type}
      dir={dir}
      title={title}
      disabled={isDisabled}
      aria-busy={isLoading ? 'true' : 'false'}
      data-uiv-state={state}
      data-testid={testId}
      onClick={isLoading ? undefined : onClick}
      className={[
        styles.button,
        sizeCls,
        stateCls,
        isRtl ? styles.isRtl : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className={styles.outline} aria-hidden="true" />
      <span className={styles.wave} aria-hidden="true" />
      <span className={styles.inner}>
        <span className={styles.icon} aria-hidden="true">
          {isLoading ? (
            <span className={styles.spinner} />
          ) : isSent ? (
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          ) : isError ? (
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M12 8v4" />
              <path d="M12 16h.01" />
            </svg>
          ) : (
            <svg
              className={styles.iconDefault}
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m22 2-7 20-4-9-9-4Z" />
              <path d="M22 2 11 13" />
            </svg>
          )}
        </span>
        <span className={styles.labelWrap}>{text}</span>
      </span>
    </button>
  );
}

export default AnimatedSendButton;
