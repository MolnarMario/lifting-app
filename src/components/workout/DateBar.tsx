import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { addDays, formatDateLong, formatDateShort, isPlausibleDate } from "../../lib/format";

interface Props {
  date: string;
  today: string;
  onDateChange: (next: string) => void;
}

export function DateBar({ date, today, onDateChange }: Props) {
  const isToday = date === today;

  return (
    <div className="datebar">
      <button className="round" onClick={() => onDateChange(addDays(date, -1))} aria-label="Previous day">
        <ChevronLeft aria-hidden="true" />
      </button>

      <div className="date-center">
        <Calendar aria-hidden="true" />
        <span className="date-text">
          <span className="date-long">{formatDateLong(date)}</span>
          <span className="date-short">{formatDateShort(date)}</span>
        </span>
        <input
          type="date"
          className="date-native"
          value={date}
          aria-label="Pick a date"
          onChange={(e) => {
            // A year still being typed arrives as the year 2, then 20, then 202.
            if (isPlausibleDate(e.target.value)) onDateChange(e.target.value);
          }}
        />
      </div>

      <button className="round" onClick={() => onDateChange(addDays(date, 1))} aria-label="Next day">
        <ChevronRight aria-hidden="true" />
      </button>

      {!isToday && (
        <button className="today-btn" onClick={() => onDateChange(today)}>
          Today
        </button>
      )}
    </div>
  );
}
