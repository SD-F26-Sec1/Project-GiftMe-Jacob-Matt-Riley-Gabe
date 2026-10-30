# GiftMe: proof of concept

A working demo of the core GiftMe flow:

1. Sign in with email and password, **or** continue as a guest
2. Create an empty wishlist
3. Add entries (plain text for now)
4. Share the wishlist with a link; anyone with the link sees it live, read-only

**Stack:** plain HTML/CSS/JavaScript in the browser, with **Firebase** (Google's hosted backend) providing sign-in and the database.

Access the website here!: https://giftme-e0ef0.web.app

```
giftme/
├── docs/                  ← the entire website (static files)
│   ├── index.html         ← page structure (3 views: sign-in, home, one wishlist)
│   ├── style.css          ← looks
│   ├── app.js             ← all behavior (heavily commented)
│   └── firebase-config.js ← Firebase project values
├── firestore.rules        ← who may read/write what in the database
├── firebase.json          ← tells the Firebase CLI what to deploy
└── README.md
```

(The folder is called `docs/` so that GitHub Pages can publish it directly. Firebase Hosting is also pointed at it.)

---

## How the pieces fit together

```mermaid
flowchart LR
  H["Static hosting<br/>(Firebase Hosting or GitHub Pages)"] -->|"serves HTML, CSS, JS"| B["Browser<br/>(app.js)"]
  B -->|"sign in / guest"| A["Firebase Authentication"]
  B -->|"read / write lists and items"| F[("Cloud Firestore<br/>database")]
  R["firestore.rules"] -. "checks every request" .-> F
  A -. "user id (uid)" .-> B
```

The browser talks straight to Firebase. Because anyone can read a website's JavaScript, the permissions live in `firestore.rules` on Google's side, not in `app.js`.

### Data model

```mermaid
erDiagram
  USER ||--o{ LIST : owns
  LIST ||--o{ ITEM : contains
  USER {
    string uid "created by Firebase Authentication"
    string email "absent for guests"
  }
  LIST {
    string id "auto-generated, unguessable, used in share link"
    string ownerId "uid of creator"
    string title
    timestamp createdAt
  }
  ITEM {
    string id "auto-generated"
    string text
    timestamp createdAt
  }
```

In Firestore: `lists/{listId}` documents, each with an `items` subcollection.

### Where each requirement lives

| Requirement | Where |
|---|---|
| Email + password sign-in / sign-up | `handleEmailAuth()` in `app.js` → Firebase Authentication |
| Guest sign-in | `guestBtn` handler → `signInAnonymously` |
| Guest → real account, keeping lists | `linkWithCredential` inside `handleEmailAuth()` |
| Create an empty wishlist | `newListForm` handler → `addDoc(lists)` |
| Add a text entry | `newItemForm` handler → `addDoc(lists/{id}/items)` |
| Shareable link | List ID in `?list=...`; `showListView()` loads whatever ID the URL names |
| View-only for non-owners | `isOwner` check in `app.js` (convenience) **and** `firestore.rules` (the real enforcement) |
| Live updates | `onSnapshot` listeners |

---

## Known limits of this proof of concept

- Items are plain text, with no links, prices, or images.
- You can remove items, but can't delete or rename whole wishlists (deleting a list from the browser wouldn't remove its items).
- One owner per list. Anyone with the link can view; only the creator can edit.
- A guest who signs out, clears browser data, or switches devices loses access to their lists. That's why the **Create account** button exists.
- Firebase's free tier has usage limits that can change, so check the current pricing page. A class demo won't come close.

## Where this can grow (matches the project proposal)

| Feature | Approach |
|---|---|
| "Claim as purchased" | Add a `claimedBy` field on items; a rule lets non-owners set only that field; hide it from the list owner so the surprise survives |
| Recipient can edit too | Add a `collaborators` array on the list and extend the rules |
| Google / Facebook sign-in | Extra providers in Firebase Authentication, plus a `signInWithPopup` call |
| Fetch product info from a URL | Needs a small server-side function (Firebase Cloud Functions, which requires the paid Blaze plan, though usage at this scale is typically pennies) |
| Amazon / Steam / console wishlist import | Same: server-side, and some of these services have no public API |
| PWA (installable) | Add a `manifest.json` and a service worker, both static files |
| TypeScript | Rename `app.js` to `app.ts` and add a build step (Vite); do this once the features settle |

## Troubleshooting

| Symptom | Fix |
|---|---|
| Yellow "Firebase isn't connected yet" box | `docs/firebase-config.js` still has `PASTE_...` values |
| Blank page, red errors in the browser console | You opened `index.html` by double-clicking. Use the local server in Step 2 |
| "That sign-in method isn't turned on yet" | Step 1.4: enable Email/Password and Anonymous |
| "Missing or insufficient permissions" | Step 1.6: rules not published, or the Firestore database doesn't exist yet |
| "This website's address isn't authorized" | Add the domain under Authentication → Settings → Authorized domains |
| Works locally, fails after deploying | Same as the row above (GitHub Pages only) |
