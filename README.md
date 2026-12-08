# MeshPay - MERN Demo Wallet with Offline Mesh

This project is an educational payment-system and mesh-network simulation. It does not implement real UPI, banking, Bluetooth, or physical peer-to-peer offline communication.

### Live wallet and admin monitoring

Sign in to two separate browser profiles and send simulated funds between wallets. The receiver's bell shows persistent notifications. Settlement records both notifications inside its MongoDB transaction. Authenticated sockets receive user-scoped invalidations after commit and load current balances, activity and unread counts through REST. Notification retention is 90 days.

Register a dedicated administrative identity with a unique password. Verify its ID and promote that record through an authorized database connection using `db.users.updateOne({_id:ObjectId("VERIFIED_ID")},{$set:{role:"admin"}})`. Sign in again. The seeded demonstration accounts use the ordinary user role. Active users means enabled accounts.

The /api/notifications endpoints support paginated history, unread-count, individual read, read-all and deletion. Under /api/admin, dashboard and analytics summarize stored records. Users, wallets, transactions, mesh/nodes, mesh/packets, mesh/deliveries and audit-logs provide monitoring. Status changes require a reason and create an audit record in the same transaction.

Run the browser/Atlas checks with `node verify-phase5.mjs` from server and lint with `npm run lint` from the repository root. Configure MONGODB_URI, the JWT secrets and CORS_ORIGIN as described in server/.env.example.

### Mesh Network Simulation

For focused Phase 6 verification, run `node verify-phase5.mjs --realtime-only` from the server directory. This starts a separate API and React test instance, uses an isolated Atlas database, and opens a headless Edge browser. It exercises socket authentication, room access, logout, missed events, notification pagination, account status changes and audit logging. The full command without the flag also exercises offline restart and bridge recovery. A writable test-capable replica set and local Edge installation are required.

Open Offline mesh after signing in. Queue a demo payment while offline and reconnect. In the simulation panel create one SENDER, two RELAY nodes and one BRIDGE. Select each source and connect it to the next node. Select the sender and route the queued intent. Advance three forwarding rounds, select the bridge and upload. The authenticated original sender confirms the pending payment with their PIN.

The simulation API under /api/simulation stores owner-scoped nodes, encrypted packets and a unique delivery per packet and node. Paths track hops and prevent loops. Each forwarding call advances one round. Uploaded packets await sender authorization. The shared transaction service uses the same clientTransactionId for direct and mesh settlement. Browser disconnection permits local IndexedDB queuing. Server-managed routing resumes with connectivity.

Configure MONGODB_URI for a replica set, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, OFFLINE_PAYMENT_TTL_SECONDS and MESH_RSA_PRIVATE_KEY_BASE64 (base64 PKCS8 PEM). Preserve the RSA secret across restarts. Relay queues store paths and references, while the backend encrypts the submitted intent using RSA-OAEP and AES-GCM. Keep the API behind HTTPS.

Run the backend tests with npm test in server. Set MESH_INTEGRATION=1 to include the Atlas integration case, which creates and removes an isolated test database.

An encrypted offline payment-mesh simulation. A payment packet is encrypted, forwarded through virtual devices, uploaded by a bridge node, and settled exactly once. It is **not real UPI, Bluetooth, or bank integration**.

## Wallet features

- Email/password account signup and sign-in, plus seeded demo wallets (PIN `1234`).
- Wallet balances, demo top-ups, PIN-protected simulated transfers, and a transaction ledger.
- Beneficiary management, a demo admin overview, and Socket.IO dashboard refreshes.
- Offline mesh payment with encrypted packet injection, gossip rounds, bridge upload, and deferred settlement.
- All balances and transfers are simulated. This project does not connect to banks or real payment networks.

## Stack

- React + Vite dashboard
- Node.js + Express + Socket.IO API
- MongoDB Atlas + Mongoose
- RSA-OAEP, AES-256-GCM and SHA-256 through Node `crypto`

## One-time MongoDB Atlas setup

1. Create an Atlas cluster and a database user.
2. In Atlas **Network Access**, allow your development IP address. For deployment, allow the hosting platform's outbound IP range or `0.0.0.0/0` only if you understand the security trade-off.
3. Copy the Drivers connection URI and replace the password. URL-encode special characters in the password: `@` becomes `%40`, `#` becomes `%23` and `/` becomes `%2F`.
4. Atlas clusters support the MongoDB transactions used by this project.

## Local run with Atlas

1. Copy `server/.env.example` to `server/.env`.
2. Put your real Atlas URI in `server/.env` as `MONGODB_URI`.
3. Run the API and dashboard:

```powershell
cd server; npm install; npm run dev
cd client; npm install; npm run dev
```

For authentication, set `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` in `server/.env`. They must be different long random values. The refresh token is kept in an HTTP-only cookie; the short-lived access token stays only in browser memory.

Demo users are seeded as simulation accounts. Use one of the demo email addresses such as `alice.demo@meshpay.local`, with password `DemoPassword123`. Alice has the demo admin role. Every demo wallet uses PIN `1234`.

Open `http://localhost:5173`. All demo accounts use PIN `1234`.

## Deployment

### Backend - Render or Railway

Deploy the `server/` folder. Build command: `npm install`. Start command: `npm start`.

Set these environment variables in the hosting dashboard:

```text
MONGODB_URI=<your Atlas connection URI>
CORS_ORIGIN=https://your-frontend-domain.com
PORT=8080
PACKET_MAX_AGE_SECONDS=86400
IDEMPOTENCY_TTL_SECONDS=86400
```

Set the health-check path to `/health`.

### Frontend - Vercel or Netlify

Deploy the `client/` folder. Build command: `npm run build`; publish directory: `dist`.

Set this build variable:

```text
VITE_API_URL=https://your-api-domain.com/api
```

After deploying the frontend, update the backend `CORS_ORIGIN` to the final frontend URL and redeploy the backend.

## Test

```powershell
cd server; npm test
cd client; npm run build
```

## Phase 7 workspace

MeshPay is an educational wallet and mesh-network simulation. Sign in or create a demo wallet from the landing page. Overview displays the available simulated balance, recent transfers and settled volume by channel. The chart covers the transactions loaded in recent activity. Open Wallet to copy the VPA or add simulated funds. Choose a saved beneficiary or enter a VPA in Send money. Review the recipient and amount before confirming. A server-confirmed transfer opens a receipt with a copyable reference.

Transactions offers expandable details, pagination and server-side status filtering. Debounced search, status, channel, direction and inclusive UTC date filters run across the signed-in wallet’s history before pagination. Offline queue lists the payments saved for the signed-in user on this device, including expiry and last attempt. To demonstrate recovery, sign in online, disconnect, queue a payment, reconnect and confirm the wallet PIN when prompted. Open Offline mesh to select simulated nodes, inspect links, forward a packet and inspect the recorded hops. Notifications includes read and type filters. Administrators can open Admin for aggregate metrics, analytics, records and audited status changes.

The React entry point connects session, wallet and socket state. Workspace.jsx provides account and payment views, MeshDashboard.jsx handles simulation controls, Topology.jsx renders the keyboard-selectable SVG graph, and ActivityPanel.jsx renders notifications and monitoring. The design uses native controls, SVG, system fonts and CSS variables in design.css. The appearance selector persists light, dark or system preference. Desktop has a collapsible sidebar. At 800px and narrower, the bottom navigation and More menu expose the same destinations. Motion respects the operating system's reduced-motion setting.

[Desktop overview](docs/screenshots/Overview-1440-light.png) · [Mobile dark overview](docs/screenshots/Overview-390-dark.png) · [Payment receipt](docs/screenshots/payment-receipt.png) · [Mesh](docs/screenshots/Offline-mesh-1440-light.png) · [Screenshot gallery](docs/screenshots)

From the server directory, run `node verify-phase5.mjs --visual` to reproduce the browser checks and captures. This requires Microsoft Edge, installed dependencies and a configured database user permitted to create and remove an isolated test database. The harness creates demo records, performs a payment and checks ten destinations in both themes across nine viewport sizes. This measures document overflow and browser exceptions. Physical device behavior and screen-reader usability require separate testing.


### Phase 7 audit reproduction

From the server directory, run `node verify-phase5.mjs --audit` against a test-capable MongoDB connection. The runner serves a production build, creates isolated simulation data and removes its test database afterward. It checks transaction ownership and filtered pagination, browser payments and IndexedDB, keyboard controls, mobile navigation, axe WCAG A/AA rules and Lighthouse on the public landing and authenticated overview. Lighthouse uses Edge, with desktop and mobile lab profiles. The cross-browser suite uses Edge, Playwright Chromium, Firefox and WebKit on Windows. Install the Playwright engines with `node node_modules/playwright-core/cli.js install chromium firefox webkit` from the repository root.

Use `--visual` separately to refresh the screenshot gallery and check layout widths. The full restart and financial regression suite runs with `node verify-phase5.mjs` from the server directory.

### Phase 7.1 visual components

MeshPay uses Lucide React icons and the existing forest-and-lime theme. Shared icon, empty-state, loading and payment review components live in `client/src/Visuals.jsx`. Send Money suggests saved beneficiary VPAs and shows a transfer summary. The keyboard-accessible review dialog returns focus on cancellation. The receipt uses the transaction returned by the settlement API.

The mesh graph uses a dotted link for an internet-enabled bridge connection to the simulated backend. An animated forwarding edge requires a newly observed delivery receipt. Previously persisted receipts appear in the packet timeline. The graph supports keyboard node selection, zoom, horizontal pan and fit controls.

The visual suite captures desktop screens in both themes plus mobile dashboard views. It runs all ten authenticated destinations at nine viewport sizes in both themes. See the screenshot gallery above.
