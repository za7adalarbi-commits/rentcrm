/*
From Uiverse.io by _2944 - https://uiverse.io/_2944/weak-squid-36
MIT License, Copyright (c) _2944 (Матвій Овчинніков)
*/
import styles from './EmployeeStatusSwitch.module.css';

export interface EmployeeStatusSwitchProps {
  checked: boolean;
  loading?: boolean;
  disabled?: boolean;
  unavailable?: boolean;
  dir?: 'rtl' | 'ltr';
  lang?: 'ar' | 'en';
  tooltip?: string;
  employeeName?: string;
  onToggle?: (nextChecked: boolean) => void;
  testId?: string;
}

export function EmployeeStatusSwitch({
  checked,
  loading = false,
  disabled = false,
  unavailable = false,
  dir = 'rtl',
  lang = 'ar',
  tooltip,
  employeeName = '',
  onToggle,
  testId,
}: EmployeeStatusSwitchProps) {
  const isEn = lang === 'en';
  const isLocked = disabled || unavailable || loading;
  const statusLabel = loading
    ? isEn
      ? 'Updating...'
      : 'جاري التحديث...'
    : unavailable
      ? isEn
        ? 'Unavailable'
        : 'غير متاح'
      : checked
        ? isEn
          ? 'Active'
          : 'نشط'
        : isEn
          ? 'Disabled'
          : 'معطل';

  const resolvedTooltip =
    tooltip ||
    (unavailable
      ? isEn
        ? 'This account cannot be toggled under current security rules'
        : 'لا يمكن تعديل حالة هذا الحساب وفق سياسة الأمان'
      : checked
        ? isEn
          ? `Disable ${employeeName || 'employee'}`
          : `إيقاف حساب ${employeeName || 'الموظف'}`
        : isEn
          ? `Activate ${employeeName || 'employee'}`
          : `تفعيل حساب ${employeeName || 'الموظف'}`);

  return (
    <div
      className={[styles.wrapper, dir === 'rtl' ? styles.isRtl : ''].filter(Boolean).join(' ')}
      dir={dir}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked ? 'true' : 'false'}
        aria-busy={loading ? 'true' : 'false'}
        aria-label={resolvedTooltip}
        title={resolvedTooltip}
        disabled={isLocked}
        data-testid={testId}
        onClick={() => {
          if (!isLocked && onToggle) {
            onToggle(!checked);
          }
        }}
        className={styles.switch}
      >
        <span
          className={[
            styles.slider,
            unavailable ? styles.sliderUnavailable : checked ? styles.sliderActive : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <span
            className={[styles.circle, checked ? styles.circleActive : '']
              .filter(Boolean)
              .join(' ')}
          >
            {loading ? (
              <span className={styles.spinner} aria-hidden="true" />
            ) : checked ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            )}
          </span>
        </span>
      </button>
      <span
        className={[
          styles.statusText,
          unavailable ? styles.textUnavailable : checked ? styles.textActive : styles.textDisabled,
        ].join(' ')}
      >
        {statusLabel}
      </span>
    </div>
  );
}

export default EmployeeStatusSwitch;
