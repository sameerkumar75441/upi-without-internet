import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  Check,
  CloudOff,
  CreditCard,
  Ellipsis,
  Eye,
  EyeOff,
  Inbox,
  LayoutDashboard,
  LockKeyhole,
  Monitor,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  Router,
  Send,
  Server,
  ShieldCheck,
  Smartphone,
  Sun,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";

import { apiClient } from "./services/apiClient.js";
import { money } from "./utils/formatters.js";

const icons = {
  Overview: LayoutDashboard,
  "Send money": Send,
  Wallet,
  Transactions: CreditCard,
  Beneficiaries: Users,
  "Offline queue": CloudOff,
  "Offline mesh": Network,
  Notifications: Bell,
  Profile: UserRound,
  Admin: ShieldCheck,
  system: Monitor,
  light: Sun,
  dark: Moon,
  collapse: PanelLeftClose,
  expand: PanelLeftOpen,
  plus: Plus,
  incoming: ArrowDownLeft,
  outgoing: ArrowUpRight,
  check: Check,
  more: Ellipsis,
  eye: Eye,
  hidden: EyeOff,
  empty: Inbox,
  lock: LockKeyhole,
  SENDER: Smartphone,
  RELAY: Radio,
  BRIDGE: Router,
  BACKEND: Server,
};

export function Icon({ name, size = 18, ...props }) {
  const Glyph = icons[name] || Inbox;

  return <Glyph size={size} strokeWidth={1.8} aria-hidden="true" {...props} />;
}

export function EmptyState({ icon = "empty", children }) {
  return (
    <div className="empty-state">
      <Icon name={icon} size={25} />
      <p>{children}</p>
    </div>
  );
}

export function Loading() {
  return (
    <div className="loading-shape" role="status" aria-label="Loading">
      <i />
      <i />
      <i />
    </div>
  );
}

export function BeneficiaryOptions({ owner }) {
  const [contacts, setContacts] = useState([]);

  useEffect(() => {
    let live = true;

    apiClient("/beneficiaries")
      .then((response) => {
        if (live) setContacts(response.items);
      })
      .catch(() => {});

    return () => {
      live = false;
    };
  }, [owner]);

  return (
    <datalist id="saved-recipients">
      {contacts.map((contact) => (
        <option key={contact._id} value={contact.beneficiaryVpa}>
          {contact.displayName}
        </option>
      ))}
    </datalist>
  );
}

export function ReviewPayment({ amount, to, from, online, busy, approve }) {
  const dialog = useRef(null);

  return (
    <>
      <button
        className="primary full"
        disabled={busy}
        onClick={() => dialog.current.showModal()}
      >
        Send {money(amount)} <Icon name="outgoing" />
      </button>

      <dialog
        className="payment-review"
        ref={dialog}
        aria-labelledby="review-heading"
      >
        <form method="dialog">
          <Icon name="lock" size={26} />
          <h2 id="review-heading">Review payment</h2>
          <strong className="review-amount">{money(amount)}</strong>

          <dl>
            <div>
              <dt>From wallet</dt>
              <dd>{from}</dd>
            </div>

            <div>
              <dt>Recipient</dt>
              <dd>{to}</dd>
            </div>

            <div>
              <dt>Payment mode</dt>
              <dd>{online ? "Online demo transfer" : "Offline queue"}</dd>
            </div>
          </dl>

          <p>
            {online
              ? "Confirm to submit this demo transfer."
              : "Your payment will wait for reconnection and PIN confirmation."}
          </p>

          <footer>
            <button autoFocus>Cancel</button>
            <button className="primary" onClick={() => approve()}>
              Confirm payment
            </button>
          </footer>
        </form>
      </dialog>
    </>
  );
}
