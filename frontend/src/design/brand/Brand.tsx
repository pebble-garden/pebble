import { Link } from 'react-router'

export function Brand() {
  return (
    <Link to="/" aria-label="Pebble home">
      <img
        className="brand"
        src="/pebble/pebble-wordmark.svg"
        alt="Pebble"
        width="150"
        height="66"
      />
    </Link>
  );
}
