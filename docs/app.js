import { initializeApp } from 'firebase/app';

import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut,
  EmailAuthProvider,
  linkWithCredential,
  reauthenticateWithCredential,
  updatePassword,
  connectAuthEmulator
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  addDoc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  arrayUnion,
  arrayRemove,
  connectFirestoreEmulator
} from 'firebase/firestore';
import { firebaseConfig } from "./firebase-config.js";

// ---- tiny helpers -----------------------------------------------------------
const $ = (id) => document.getElementById(id);
const show = (el, visible = true) => el.classList.toggle("hidden", !visible);

// ---- stop early if Firebase hasn't been configured yet ----------------------
if (firebaseConfig.apiKey.startsWith("PASTE")) {
  show($("setupBanner"));
  throw new Error("Firebase config not filled in yet (docs/firebase-config.js)");
}

// ---- connect to Firebase ----------------------------------------------------
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

//---- Connect to emulator if running-------------------------------------------
// if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
//   connectAuthEmulator(auth, "http://localhost:9099");
//   connectFirestoreEmulator(db, "localhost", 8080);
// }



// ---- page state -------------------------------------------------------------
// Which wishlist is the URL pointing at?   https://site/?list=abc123  ->  "abc123"
const listId = new URLSearchParams(location.search).get("list");

//Which user profile is the URL pointing at?   https://site/?uid=abc123  ->  "abc123"
const linkedUserId = new URLSearchParams(location.search).get("uid");

//Check if link to profile view https://site/?view=settings
const isSettingsView = (new URLSearchParams(location.search).get("view")) == "settings";

let currentUser = null;   // Firebase user object, or null if signed out
let upgradeMode = false;  // true while a guest is converting to a real account
let authMode = "signin";
let unsubscribers = [];   // functions that stop our live listeners
let parsedImportItems = [];
let isFriend = false;   // is the profile being viewed already in my friends array?

function stopListening() {
  unsubscribers.forEach((stop) => stop());
  unsubscribers = [];
}

function isSafeImageUrl(value) {
  if (!value) return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function parseDelimitedText(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  const finishRow = () => {
    row.push(field);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
    row = [];
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (character === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (character === delimiter && !quoted) {
      row.push(field);
      field = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      finishRow();
      if (character === "\r" && text[i + 1] === "\n") i++;
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error("A quoted CSV field was not closed.");
  if (field !== "" || row.length > 0) finishRow();
  return rows;
}


function parseImportFile(fileName, text) {
  const extension = fileName.split(".").pop().toLowerCase();
  const contents = text.replace(/^\uFEFF/, "");
  const columns = ["item_number", "name", "item_link", "image_url", "price"];
  const requiredColumns = columns.slice(0, 4);
  let rows;
  let indexes = [0, 1, 2, 3, 4];

  if (extension === "csv") {
    rows = parseDelimitedText(contents, ",");
    const header = (rows.shift() || []).map((value) => value.trim().toLowerCase());
    if (!requiredColumns.every((column) => header.includes(column))) {
      throw new Error("CSV header must include item_number,name,item_link,image_url.");
    }
    indexes = columns.map((column) => header.indexOf(column));
  } else if (extension === "txt") {
    rows = contents
      .split(/\r\n|\r|\n/)
      .filter((line) => line.trim() !== "")
      .map((line) => line.split("\t"));
    if (requiredColumns.every((column, index) =>
      rows[0]?.[index]?.trim().toLowerCase() === column
    )) {
      rows.shift();
    }
  } else {
    throw new Error("Choose a .csv or .txt file.");
  }

  return rows
    .map((row) => {
      const value = (index) => (row[index] || "").trim();
      return {
        itemNumber: value(indexes[0]),
        text: value(indexes[1]),
        itemLink: value(indexes[2]),
        imageUrl: value(indexes[3]),
        itemPrice: value(indexes[4]),
      };
    })
    .filter((item) => item.text)
    .map((item) => {
      if (item.itemPrice && (!Number.isFinite(Number(item.itemPrice)) || Number(item.itemPrice) < 0)) {
        throw new Error(`Price for "${item.text}" must be a non-negative number.`);
      }
      return item;
    });
}


// =============================================================================
// ROUTER: decides which view to show. Runs at startup and after any change in
// who is signed in.
// =============================================================================
function render() {
  stopListening();
  currentUser = auth.currentUser;

  show($("authView"), false);
  show($("homeView"), false);
  show($("listView"), false);
  show($("listError"), false);
  show($("profileSettingsView"), false);
  show($("profileView"), false);
  renderHeader();

  if (upgradeMode || (!listId && !currentUser)) {
    showAuthView();
  } else if (listId) {
    showListView();   // works even when signed out: anyone with the link can view
  } else if (isSettingsView){
    showProfileSettingsView(); 
  } else if (linkedUserId){
    showProfileView();
  }
  else {
    showHomeView();
  }

}

async function getUserName(userid){
  const ref = doc(db, "users", userid);
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data().username : undefined;

}

function renderHeader() {
  const signedIn = !!currentUser;
  const isGuest = signedIn && currentUser.isAnonymous;
  show($("userbar"), signedIn);
  show($("upgradeBtn"), isGuest && !upgradeMode);
  show($("signInLink"), !signedIn && !!listId);   // viewers of a shared link
  
  
  $("userLink").textContent = isGuest ? "Guest" : "User";
  //Get username and set profile link
  if (signedIn){
    getUserName(currentUser.uid).then((userName) => {
    $("userLink").textContent = isGuest ? "Guest" : userName ?? "User";
  });  
  }
  
  
  if (signedIn && !isGuest) $("userLink").href = `?uid=${currentUser.uid}`;
  else $("userLink").href = "./";

  show($("settingsLink"), signedIn && !isGuest);
}

//Check if user has user document. If not create it.
async function ensureUserDoc(){  
  const signedIn = !!currentUser;
  const isGuest = signedIn && currentUser.isAnonymous;
  if (!signedIn || isGuest) return;

  try {
    const ref = doc(db, "users", currentUser.uid);
    const userDoc = await getDoc(ref);
    if (!userDoc.exists()){
      const newUsername = "User" + currentUser.uid.slice(0,5);

      await setDoc(ref, {"username": newUsername});
    }
  }
  catch (err){
    console.error("Error checking user doc", err);
  }
  
}



// Firebase reacts to sign-in state changes by calling this function. It also
// fires once at startup, after Firebase has restored any previous session.
onAuthStateChanged(auth, () => {
  render();
  ensureUserDoc();
}
);

// =============================================================================
// VIEW 1: SIGN IN / SIGN UP / GUEST
// =============================================================================
function showAuthView() {
  const isSigningUp = upgradeMode || authMode === "signup";
  show($("authView"));
  show($("confirmPasswordField"), isSigningUp);
  show($("authModePrompt"), !upgradeMode);
  show($("guestArea"), !upgradeMode && !isSigningUp);
  show($("cancelUpgradeBtn"), upgradeMode);
  $("confirmPassword").required = isSigningUp;
  $("password").autocomplete = isSigningUp ? "new-password" : "current-password";
  $("signInBtn").textContent = isSigningUp ? "Create account" : "Sign in";
  $("authTitle").textContent = upgradeMode
    ? "Save your wishlists"
    : isSigningUp ? "Create your account" : "Welcome to GiftMe";
  $("authSubtitle").textContent = upgradeMode
    ? "Create an account so your guest wishlists aren't lost."
    : "Make wishlists and share them with a link.";
  $("authModeBtn").textContent = isSigningUp ? "Sign in" : "Create account";
  $("authModePromptText").textContent = isSigningUp
    ? "Already have an account? "
    : "New to GiftMe? ";
  setAuthError("");
}

function setAuthError(message) {
  $("authError").textContent = message;
  show($("authError"), message !== "");
}

function friendlyAuthError(err) {
  switch (err.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Wrong email or password.";
    case "auth/email-already-in-use":
    case "auth/credential-already-in-use":
      return "An account with that email already exists. Try signing in instead.";
    case "auth/weak-password":
      return "Password must be at least 6 characters.";
    case "auth/invalid-email":
      return "That doesn't look like a valid email address.";
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
      return "That sign-in method isn't turned on yet. In the Firebase console go to Authentication > Sign-in method and enable it.";
    case "auth/network-request-failed":
      return "Network error. Check your connection and try again.";
    case "auth/unauthorized-domain":
      return "This website's address isn't authorized. In the Firebase console go to Authentication > Settings > Authorized domains and add it.";
    default:
      return err.message;
  }
}

async function handleEmailAuth(mode) {
  if (!$("authForm").reportValidity()) return;   // browser checks required fields

  const email = $("email").value.trim();
  const password = $("password").value;
  setAuthError("");

  if (mode === "signup" && password !== $("confirmPassword").value) {
    setAuthError("Passwords do not match.");
    return;
  }

  try {
    if (mode === "signin") {
      await signInWithEmailAndPassword(auth, email, password);
    } else if (auth.currentUser?.isAnonymous) {
      // A guest is creating an account: ATTACH the email/password to the existing
      // guest user. Same user id, so their wishlists carry over.
      const credential = EmailAuthProvider.credential(email, password);
      await linkWithCredential(auth.currentUser, credential);
      upgradeMode = false;
      render();   // linking doesn't trigger onAuthStateChanged, so redraw by hand
      ensureUserDoc();
    } else {
      await createUserWithEmailAndPassword(auth, email, password);
    }
    $("password").value = "";
    $("confirmPassword").value = "";
  } catch (err) {
    setAuthError(friendlyAuthError(err));
  }
}

document.addEventListener("click", async (e) => {

  if (e.target.id === "authModeBtn") {
    authMode = authMode === "signin" ? "signup" : "signin";
    setAuthError("");
    showAuthView();
  }

  if (e.target.id === "guestBtn") {
    setAuthError("");
    try {
      await signInAnonymously(auth);
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    }
  }

  if (e.target.id === "upgradeBtn") {
    upgradeMode = true;
    render();
  }

  if (e.target.id === "cancelUpgradeBtn") {
    upgradeMode = false;
    authMode = "signin";
    render();
  }

  if (e.target.id === "signOutBtn") {
    if (currentUser?.isAnonymous && !confirm("Guests who sign out lose access to their wishlists. Sign out anyway?")) {
      return;
    }
    upgradeMode = false;
    authMode = "signin";
    await signOut(auth);   // triggers onAuthStateChanged -> render()
  }

  if (e.target.id === "autofill") {
    //wait until we setup backend
  }
});

// =============================================================================
// VIEW 2: HOME (my wishlists + create a wishlist)
// =============================================================================
function showHomeView() {
  show($("homeView"));

  // Only lists I own. (firestore.rules refuses queries that aren't filtered like this.)
  const myListsQuery = query(
    collection(db, "lists"),
    where("ownerId", "==", currentUser.uid)
  );

  const stop = onSnapshot(
    myListsQuery,
    (snapshot) => {
      // createdAt is briefly null for a list we just created (the server hasn't
      // stamped it yet), so treat "null" as "right now".
      const millis = (list) => list.createdAt?.toMillis() ?? Date.now();
      const lists = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => millis(b) - millis(a));   // newest first

      const ul = $("myLists");
      ul.replaceChildren();   // clear old rows
      lists.forEach((list) => {
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = `?list=${list.id}`;
        link.textContent = list.title;   // textContent (not innerHTML) = safe from HTML injection
        li.append(link);
        ul.append(li);
      });
      show($("noLists"), lists.length === 0);
    },
    (err) => showError("Couldn't load your wishlists: " + err.message)
  );
  unsubscribers.push(stop);
}

// =============================================================================
// VIEW 3: ONE WISHLIST (owner can edit; everyone else is read-only)
// =============================================================================
function showListView() {
  show($("listView"));

  let isOwner = false;
  let items = [];   // latest items from Firestore, as { id, text }

  // Redraws the item list. Called whenever the items OR the owner status change.
  function paintItems() {
    const ul = $("items");
    ul.replaceChildren();
    items.forEach((item) => {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = item.text;
      text.className = "clickable";
      text.addEventListener("click", () => openItemDetails(item));
      if (item.itemLink && isSafeImageUrl(item.itemLink)) {
        const link = document.createElement("a");
        link.href = item.itemLink;
        link.textContent = "Link";
        li.append(link);
      }
      if (item.imageUrl && isSafeImageUrl(item.imageUrl)) {
        const image = document.createElement("img");
        image.src = item.imageUrl;
        image.alt = `Image for ${item.text}`;
        image.className = "clickable";
        image.addEventListener("click", () => openItemDetails(item));
        image.addEventListener("error", () => image.remove(), { once: true });
        li.append(image);
      }

      li.append(text);
      if (item.itemPrice) {
        const price = document.createElement("span");
        price.textContent = `$${item.itemPrice}`;
        li.append(price);
      }

      if (isOwner) {
        const edit = document.createElement("button");
        edit.className = "edit";
        edit.textContent = "Edit";
        edit.addEventListener("click", () => modal(true, `
        <form name="editItem">
          <h3>Edit item</h3>
          <input type="hidden" name="itemId" value="${item.id}">
          <span>
            <label for="itemName">Name</label>
            <input id="itemName" name="itemText" type="text" maxlength="200" value="${item.text}" required>
          </span>
          <span>
            <label for="itemLink">Item Link</label>
            <input id="itemLink" name="itemLink" type="url" maxlength="2048" value="${item.itemLink || ""}" placeholder="Item link (optional)">
          </span>
          <span>
            <label for="itemImageUrl">Image URL</label>
            <input id="itemImageUrl" type="url" name="itemImageUrl" maxlength="2048" value="${item.imageUrl}" placeholder="Image URL (optional)">
          </span>
          <span>
            <label for="itemPrice">Price</label>
            <input id="itemPrice" type="number" name="itemPrice" step="0.01" min="0" value="${item.itemPrice || ""}" placeholder="Price (optional)">
          </span>
          <div class="row">
            <button type="submit">Save</button>
            <button type="button" class="secondary cancel">Cancel</button>
          </div>
        </form>`));

        li.append(edit);
        const del = document.createElement("button");
        del.className = "del";
        del.textContent = "Remove";
        del.addEventListener("click", () =>
          deleteDoc(doc(db, "lists", listId, "items", item.id)).catch((err) =>
            showError("Couldn't remove that item: " + err.message)
          )
        );
        li.append(del);
      }
      ul.append(li);
    });
    show($("noItems"), items.length === 0);

    const total = items.reduce((sum, i) => sum + (Number(i.itemPrice) || 0), 0);
    $("listTotal").textContent = `${items.length} items · Total $${total.toFixed(2)}`;
  }

// Open the pop-up showing one item's details
function openItemDetails(item) {
  modal(true, "");   // open the pop-up with nothing in it yet
  const container = document.querySelector(".modal-container");

  const title = document.createElement("h3");
  title.textContent = item.text;
  container.append(title);

    if (item.imageUrl && isSafeImageUrl(item.imageUrl)) {
    const image = document.createElement("img");
    image.src = item.imageUrl;
    image.alt = `Image for ${item.text}`;
    image.addEventListener("error", () => image.remove(), { once: true });
    container.append(image);
  }

  if (item.itemPrice) {
    const price = document.createElement("p");
    price.textContent = `$${item.itemPrice}`;
    container.append(price);
  }

  if (item.itemLink && isSafeImageUrl(item.itemLink)) {
    const link = document.createElement("a");
    link.href = item.itemLink;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "View item online";
    container.append(link);
  }

  const close = document.createElement("button");
  close.type = "button";
  close.className = "secondary cancel";   // your existing click handler already closes the pop-up for "cancel"
  close.textContent = "Close";
  container.append(close);
}

  // Listener 1: the wishlist document itself (title, owner)
  const stopList = onSnapshot(
    doc(db, "lists", listId),
    (snap) => {
      if (!snap.exists()) {
        $("listTitle").textContent = "Wishlist not found";
        $("listOwnerNote").textContent = "This link may be wrong, or the list was removed.";
        show($("shareBox"), false);
        show($("addItemBtn"), false);
        show($("importItemsBtn"), false);
        show($("noItems"), false);
        return;
      }
      const data = snap.data();
      isOwner = !!currentUser && data.ownerId === currentUser.uid;

      $("listTitle").textContent = data.title;
      document.title = `${data.title} · GiftMe`;
      $("listOwnerNote").textContent = isOwner
        ? "This is your wishlist."
        : "You're viewing a shared wishlist (read-only).";

      // location.origin + location.pathname = this page's address without ?query
      $("shareLink").value = `${location.origin}${location.pathname}?list=${listId}`;
      show($("shareBox"), isOwner);
      show($("addItemBtn"), isOwner);
      show($("importItemsBtn"), isOwner);
      show($("backLink"), !!currentUser);
      paintItems();
    },
    (err) => showError("Couldn't load this wishlist: " + err.message)
  );

  // Listener 2: the items inside it, oldest first
  const stopItems = onSnapshot(
    query(collection(db, "lists", listId, "items"), orderBy("createdAt")),
    (snapshot) => {
      items = snapshot.docs.map((d) => ({ id: d.id, itemLink: d.data().itemLink || "", text: d.data().text, imageUrl: d.data().imageUrl || "", itemPrice: d.data().itemPrice || null }));
      paintItems();
    },
    (err) => showError("Couldn't load the items: " + err.message)
  );

  unsubscribers.push(stopList, stopItems);
}

// =============================================================================
// VIEW 4: PROFILE SETTINGS PAGE
// =============================================================================
function showProfileSettingsView() {

  if (currentUser.isAnonymous){
    showHomeView();
    return;
  }

  show($("profileSettingsView"));

  

  $("profileUserEmail").textContent = currentUser.email;
  getUserName(currentUser.uid).then((userName) => {
    $("profileUserName").textContent = userName;
  });
  
}

// =============================================================================
// VIEW 5: PROFILE PAGE
// =============================================================================
function showProfileView(){

  isFriend = false;
  $("addFriendBtn").textContent = "Add Friend";

  show($("profileView"));
  const signedIn = !!currentUser;
  const isGuest = signedIn && auth.currentUser.isAnonymous;
  const canFriend = !!currentUser && !isGuest && currentUser.uid !== linkedUserId;
  show($("addFriendBtn"), canFriend);

  if (canFriend) {
    getUserFriendsArray(currentUser.uid)
      .then((friends) => {
        isFriend = friends.includes(linkedUserId);
        $("addFriendBtn").textContent = isFriend ? "Remove Friend" : "Add Friend";
      })
      .catch((err) => console.error("Couldn't load friends:", err));
  }
  
  getUserName(linkedUserId).then((userName) => {
    $("profileHeader").textContent = `${userName ?? "User"}`
    $("profileListsHeader").textContent = `${userName ?? "User"}'s Wishlists`
    $("profileFriendsListHeader").textContent = `${userName ?? "User"}'s Friends`
  });

  // Get linked user's lists
  const userListsQuery = query(
    collection(db, "lists"),
    where("ownerId", "==", linkedUserId)
  );
  

  const stop = onSnapshot(
    userListsQuery,
    (snapshot) => {
      // createdAt is briefly null for a list we just created (the server hasn't
      // stamped it yet), so treat "null" as "right now".
      const millis = (list) => list.createdAt?.toMillis() ?? Date.now();
      const lists = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => millis(b) - millis(a));   // newest first

      const ul = $("userLists");
      ul.replaceChildren(); //clear old rows
      lists.forEach((list) => {
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = `?list=${list.id}`;
        link.textContent = list.title;
        li.append(link);
        ul.append(li);
      });
      show($("noUserLists"), lists.length === 0);
    },
    (err) => showError("Couldn't load your wishlists: " + err.message)
  );

  unsubscribers.push(stop);

  getUserFriendsArray(linkedUserId).then (friendsArray => {
    console.log(friendsArray.length);
    if (friendsArray.length == 0){
      show($("noUserFriends"), true);
    }
    else {
      const ul = $("userFriendsList");
      ul.replaceChildren();
      friendsArray.forEach((friend) => {
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = `?uid=${friend}`;
        link.textContent = "User";      // shown until the name loads
        getUserName(friend)
          .then((name) => { if (name) link.textContent = name; })
          .catch((err) => console.error("friend name:", err));
        li.append(link);
        ul.append(li);
      });
    }
  });
  
  
  
}

$("copyBtn").addEventListener("click", async () => {
  const link = $("shareLink").value;
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    $("shareLink").select();        // fallback: highlight it so the user can press Ctrl+C
    document.execCommand("copy");
  }
  $("copyBtn").textContent = "Copied!";
  setTimeout(() => ($("copyBtn").textContent = "Copy link"), 1500);
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();

  if (e.target.name === "changePassword") {
    //Hide labels
    show($("changePasswordError"), false);
    show($("changePasswordSuccess"), false);

    const oldPassword = $("oldPassword").value;
    const newPassword = $("newPassword").value;
    const confirmNewPassword = $("confirmNewPassword").value;

    if (newPassword !== confirmNewPassword){
      $("changePasswordError").textContent = "Passwords do not match";
      show($("changePasswordError"));
      return;
    }

    const credential = EmailAuthProvider.credential(currentUser.email, oldPassword);
    try{
      await reauthenticateWithCredential(currentUser, credential);
      // User re-authenticated.
      await updatePassword(currentUser, newPassword);
      show($("changePasswordSuccess"));

      //Clear fields

      $("oldPassword").value = "";
      $("newPassword").value = "";
      $("confirmNewPassword").value = "";
    } catch(error){
      let errMessage = friendlyAuthError(error);
      if (error.code == "auth/invalid-credential") errMessage = "Your current password is incorrect.";
      $("changePasswordError").textContent = errMessage;
      show($("changePasswordError"));
    }
  }

  if (e.target.name === "addItem") {
    const text = e.target.itemText.value.trim();
    const itemLink = e.target.itemLink.value.trim();
    const imageUrl = e.target.itemImageUrl.value.trim();
    const itemPrice = e.target.itemPrice.value.trim();
    if (!text) return;
    if (imageUrl && !isSafeImageUrl(imageUrl)) {
      showError("Image URL must use http or https.");
      return;
    }

    try {
      await addDoc(collection(db, "lists", listId, "items"), {
        text,
        itemLink: itemLink || null,
        imageUrl : imageUrl || null,
        itemPrice: itemPrice || null,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      showError("Couldn't add that item: " + err.message);
    }

    modal(false, "");
  }

  if (e.target.name === "auth") {
    handleEmailAuth(upgradeMode ? "signup" : authMode);
  }

  if (e.target.name === "newList") {
    const title = $("newListTitle").value.trim();
    if (!title || !currentUser) return;
    try {
      const ref = await addDoc(collection(db, "lists"), {
        ownerId: currentUser.uid,
        title,
        createdAt: serverTimestamp(),
      });
      location.href = `?list=${ref.id}`;   // jump straight into the new list
    } catch (err) {
      showError("Couldn't create the wishlist: " + err.message);
    }
  }

  if (e.target.name === "editItem") {
    const itemId = e.target.itemId.value;
    const text = e.target.itemText.value.trim();
    const itemLink = e.target.itemLink.value.trim();
    const itemPrice = e.target.itemPrice.value.trim();
    const imageUrl = e.target.itemImageUrl.value.trim();
    
    if (!text) return;
    if (imageUrl && !isSafeImageUrl(imageUrl)) {
      showError("Image URL must use http or https.");
      return;
    }
    try {
      await updateDoc(doc(db, "lists", listId, "items", itemId), {
        text,
        itemLink: itemLink || null,
        imageUrl: imageUrl || null,
        itemPrice: itemPrice || null,
      });
    } catch (err) {
      showError("Couldn't update that item: " + err.message);
    }
  
    modal(false, "");
  }
});


$("changeUsernameForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  show($("changeUsernameError"), false);
  if (!currentUser || currentUser.isAnonymous) return;

  const newUsername = $("newUsername").value.trim();

  //Test if alphanumeric + '_'
  if (!/^\w+$/.test(newUsername)){
    $("changeUsernameError").textContent = "Username must contain only 'a-z', '0-9, or '_'";
    show($("changeUsernameError"));
    return;
  }

  const ref = doc(db, "users", currentUser.uid);
  try{
    await updateDoc(ref, {"username": newUsername});
  }
  catch (err){
    console.error("Error changing username: ",err);
    let errMessage = friendlyAuthError(err);
    $("changeUsernameError").textContent = errMessage;
    show($("changeUsernameError"));

  }
  

  render();
});

//Get user friends array from firestore
async function getUserFriendsArray(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? (snap.data().friends ?? []) : [];
}

$("addFriendBtn").addEventListener("click", async (e) => {
  if (!currentUser || currentUser.isAnonymous) return;
  if (!linkedUserId || linkedUserId === currentUser.uid) return;

  const btn = $("addFriendBtn");
  const ref = doc(db, "users", currentUser.uid);
  btn.disabled = true;   // stop double-clicks while the writing

  try {
    if (isFriend) {
      await updateDoc(ref, { friends: arrayRemove(linkedUserId) });
      isFriend = false;
    } else {
      await updateDoc(ref, { friends: arrayUnion(linkedUserId) });
      isFriend = true;
    }
    btn.textContent = isFriend ? "Remove Friend" : "Add Friend";
  } catch (err) {
    console.error("Error updating friends list", err);
    showError("Couldn't update your friends list: " + err.message);
  } finally {
    btn.disabled = false;
  }
});  

// ---- shared error display ---------------------------------------------------
function showError(message) {
  $("listError").textContent = message;
  show($("listError"));
}

// =============================================================================
// 3.1 MODAL
// =============================================================================

function modal(open, content) {
  const modal = document.querySelector(".modal-background");
  const container = document.querySelector(".modal-container");

  modal.style.display = open ? "flex" : "none";
  container.innerHTML = content;
}

document.addEventListener("click", (e) => {
  if (e.target.classList.contains("cancel")) {
    modal(false, "");
  }

  if (e.target.classList.contains("addItem")) {
    modal(true, `
        <form name="addItem">
          <h3>Add item</h3>
          <span>
            <label for="itemName">Name</label>
            <input id="itemName" name="itemText" type="text" maxlength="64" placeholder="Name" required>
          </span>
          <span>
            <label for="itemLink">Item Link</label>
            <span id="itemLinkContainer">
              <input id="itemLink" name="itemLink" type="url" maxlength="2048" placeholder="Item Link (Optional)">
              <button id="autofill" class="secondary">Autofill</button>
            </span>
          </span>
          <span>
            <label for="itemImageUrl">Image URL</label>
            <input id="itemImageUrl" type="url" name="itemImageUrl" maxlength="2048" placeholder="Image URL (optional)">
          </span>
          <span>
            <label for="itemPrice">Price</label>
            <input id="itemPrice" type="number" name="itemPrice" step="0.01" min="0" placeholder="Price (optional)">
          </span>
          <div class="row">
            <button type="submit">Add</button>
            <button type="button" class="secondary cancel">Cancel</button>
          </div>
        </form>
    `);
  }
});

$("importItemsBtn").addEventListener("click", () => {
  $("importItemsFile").click();
});

$("importItemsFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  let importedCount = 0;
  try {
    show($("listError"), false);
    show($("importStatus"), false);
    parsedImportItems = parseImportFile(file.name, await file.text());
    if (parsedImportItems.length === 0) {
      throw new Error("The file contains no items with a name.");
    }

    for (const item of parsedImportItems) {
      await addDoc(collection(db, "lists", listId, "items"), {
        text: item.text,
        itemLink: item.itemLink || null,
        imageUrl: item.imageUrl || null,
        itemPrice: item.itemPrice || null,
        createdAt: serverTimestamp(),
      });
      importedCount++;
    }

    $("importStatus").textContent = `Imported ${importedCount} items.`;
    show($("importStatus"));
    parsedImportItems = [];
  } catch (err) {
    if (importedCount > 0) {
      $("importStatus").textContent = `Imported ${importedCount} items before the import stopped.`;
      show($("importStatus"));
    }
    showError(`Couldn't import file: ${err.message}`);
  } finally {
    e.target.value = "";
  }
});