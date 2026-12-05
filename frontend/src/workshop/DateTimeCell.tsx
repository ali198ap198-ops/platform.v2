import { formatDateTime } from "./utils";

// Table cell with the date and the time on separate lines, so a narrow
// column breaks between them and never inside the date.
function DateTimeCell({ value }: { value: string | null }) {
  const [date, ...time] = formatDateTime(value).split(" ");
  return (
    <td className="date-cell">
      <span>{date}</span>
      {time.length > 0 && <span>{time.join(" ")}</span>}
    </td>
  );
}

export default DateTimeCell;
