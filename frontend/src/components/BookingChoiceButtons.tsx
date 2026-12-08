export function BookingChoiceButtons<Value extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="kiosk-choices" disabled={disabled}>
      <legend>{label}</legend>
      <div className="kiosk-choice-buttons">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="btn btn-secondary"
            aria-pressed={option.value === value}
            onClick={() => {
              if (option.value !== value) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
