// Authentication, First-Login Setup Gate, Password Change & API Secrets

import {
    db,
    auth,
    PROFILES,
    getConfigDoc,
    getUserProfileDoc,
    getDoc,
    setDoc,
    writeBatch,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    deleteUser,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updatePassword
} from "./firebase-config.js";

export function formatAuthError(err) {
    const code = err?.code || "";
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
        return "Incorrect password for this profile. Please try again.";
    }
    if (code === "auth/too-many-requests") {
        return "Too many login attempts. Wait a moment and try again.";
    }
    if (code === "auth/weak-password") {
        return "Password must be at least 8 characters long.";
    }
    if (code === "auth/operation-not-allowed") {
        return "Email/Password sign-in is not enabled yet in Firebase Console (Authentication -> Sign-in method -> Email/Password).";
    }
    if (code === "auth/network-request-failed") {
        return "Network error contacting Firebase Auth. Check your connection and try again.";
    }
    if (code === "permission-denied") {
        return "Firestore rejected this request. Check that the setup passcode is correct and Firestore rules are published.";
    }
    return err?.message || "Authentication failed.";
}

export async function fetchProfileStatus() {
    try {
        const snap = await getDoc(getConfigDoc("profile_status"));
        if (!snap.exists()) {
            return { alyssa_initialized: false, devyn_initialized: false };
        }
        const d = snap.data() || {};
        return {
            alyssa_initialized: Boolean(d.alyssa_initialized),
            devyn_initialized: Boolean(d.devyn_initialized)
        };
    } catch (err) {
        console.warn("Could not read profile_status:", err.message);
        return { alyssa_initialized: false, devyn_initialized: false };
    }
}

export async function signInProfile(profileKey, password) {
    const profile = PROFILES[profileKey];
    if (!profile) throw new Error("Unknown profile selected.");
    if (!password) throw new Error("Please enter your password.");

    const cred = await signInWithEmailAndPassword(auth, profile.email, password);
    const profSnap = await getDoc(getUserProfileDoc(profileKey));
    if (!profSnap.exists()) {
        await signOut(auth);
        throw new Error("This profile has not completed first-login setup yet. Switch to First-Login Setup to finish.");
    }
    const profData = profSnap.data() || {};
    if (profData.uid !== cred.user.uid) {
        await signOut(auth);
        throw new Error("Signed-in account UID does not match the registered profile owner.");
    }
    return { user: cred.user, profileKey, profileData: profData };
}

export async function initializeProfileFirstLogin(profileKey, password, confirmPassword, invitePasscode) {
    const profile = PROFILES[profileKey];
    if (!profile) throw new Error("Unknown profile selected.");
    if (!password || password.length < 8) {
        throw new Error("Please choose a password with at least 8 characters.");
    }
    if (password !== confirmPassword) {
        throw new Error("Passwords do not match.");
    }
    const cleanPasscode = String(invitePasscode || "").trim();
    if (cleanPasscode.length < 6) {
        throw new Error("Please enter the one-time setup passcode (at least 6 characters).");
    }

    const preStatus = await fetchProfileStatus();
    if (preStatus[`${profileKey}_initialized`]) {
        throw new Error(`${profile.displayName}'s profile is already initialized. Please sign in with your password.`);
    }

    let userCredential = null;
    let createdFreshAuthUser = false;

    try {
        userCredential = await createUserWithEmailAndPassword(auth, profile.email, password);
        createdFreshAuthUser = true;
    } catch (authErr) {
        if (authErr?.code === "auth/email-already-in-use") {
            // Handle interrupted first-login where Auth user was created before Firestore claim committed
            userCredential = await signInWithEmailAndPassword(auth, profile.email, password);
            createdFreshAuthUser = false;
        } else {
            throw authErr;
        }
    }

    const user = userCredential.user;
    try {
        const latestStatus = await fetchProfileStatus();
        const batch = writeBatch(db);
        const nowIso = new Date().toISOString();

        batch.set(getUserProfileDoc(profileKey), {
            uid: user.uid,
            profileKey,
            displayName: profile.displayName,
            invitePasscode: cleanPasscode,
            initializedAtIso: nowIso
        });

        batch.set(getConfigDoc("profile_status"), {
            alyssa_initialized: profileKey === "alyssa" ? true : Boolean(latestStatus.alyssa_initialized),
            devyn_initialized: profileKey === "devyn" ? true : Boolean(latestStatus.devyn_initialized)
        });

        await batch.commit();
        return { user, profileKey };
    } catch (commitErr) {
        if (createdFreshAuthUser) {
            await deleteUser(user).catch(() => signOut(auth));
        } else {
            await signOut(auth).catch(() => {});
        }
        if (commitErr?.code === "permission-denied") {
            throw new Error("Setup passcode was rejected (or the invite_gate document has not been seeded yet).");
        }
        throw commitErr;
    }
}

export async function verifyCurrentUserProfile(user) {
    if (!user) return null;
    const email = String(user.email || "").toLowerCase();
    const profileKey = email === PROFILES.alyssa.email
        ? "alyssa"
        : (email === PROFILES.devyn.email ? "devyn" : null);

    if (!profileKey) {
        return { ok: false, reason: "unrecognized-account" };
    }

    try {
        const snap = await getDoc(getUserProfileDoc(profileKey));
        if (!snap.exists()) {
            return { ok: false, reason: "profile-unclaimed", profileKey };
        }
        const data = snap.data() || {};
        if (data.uid !== user.uid) {
            return { ok: false, reason: "uid-mismatch", profileKey };
        }
        return { ok: true, profileKey, profileData: data };
    } catch (err) {
        return { ok: false, reason: "read-error", profileKey, error: err };
    }
}

export async function changeUserPassword(currentPassword, newPassword, confirmPassword) {
    const user = auth.currentUser;
    if (!user || !user.email) {
        throw new Error("You must be signed in to change your password.");
    }
    if (!currentPassword) {
        throw new Error("Please enter your current password.");
    }
    if (!newPassword || newPassword.length < 8) {
        throw new Error("New password must be at least 8 characters long.");
    }
    if (newPassword !== confirmPassword) {
        throw new Error("New passwords do not match.");
    }

    const cred = EmailAuthProvider.credential(user.email, currentPassword);
    await reauthenticateWithCredential(user, cred);
    await updatePassword(user, newPassword);
}

export async function signOutProfile() {
    await signOut(auth);
}

export async function loadApiSecrets() {
    try {
        const snap = await getDoc(getConfigDoc("api_secrets"));
        if (!snap.exists()) {
            return { geminiApiKey: "", defaultModel: "gemini-4-hydrogen" };
        }
        const data = snap.data() || {};
        return {
            geminiApiKey: String(data.geminiApiKey || "").trim(),
            defaultModel: String(data.defaultModel || "gemini-4-hydrogen").trim() || "gemini-4-hydrogen"
        };
    } catch (err) {
        console.warn("Could not load api_secrets:", err.message);
        return { geminiApiKey: "", defaultModel: "gemini-4-hydrogen" };
    }
}

export async function saveApiSecrets({ geminiApiKey, defaultModel }) {
    const cleanKey = String(geminiApiKey || "").trim();
    const cleanModel = String(defaultModel || "gemini-4-hydrogen").trim() || "gemini-4-hydrogen";
    if (cleanKey.length < 20) {
        throw new Error("Please paste a valid Gemini API key.");
    }
    await setDoc(getConfigDoc("api_secrets"), {
        geminiApiKey: cleanKey,
        defaultModel: cleanModel,
        updatedAtIso: new Date().toISOString()
    });
    return { geminiApiKey: cleanKey, defaultModel: cleanModel };
}

export async function loadInviteGateAdmin() {
    try {
        const snap = await getDoc(getConfigDoc("invite_gate"));
        if (!snap.exists()) return null;
        return snap.data() || null;
    } catch (_err) {
        return null;
    }
}

export async function saveInviteGateAdmin({ passcode, active }) {
    const cleanPass = String(passcode || "").trim();
    if (cleanPass.length < 6) {
        throw new Error("Setup passcode must be at least 6 characters.");
    }
    await setDoc(getConfigDoc("invite_gate"), {
        passcode: cleanPass,
        active: Boolean(active),
        updatedAtIso: new Date().toISOString()
    });
}
