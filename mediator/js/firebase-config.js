// Firebase Configuration & Firestore modular SDK v11.6.1 for AI Mediator
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
    getFirestore,
    doc,
    collection,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    onSnapshot,
    query,
    orderBy,
    limit,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import {
    getAuth,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    deleteUser,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updatePassword
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";

export const firebaseConfig = {
    apiKey: "AIzaSyBZEMURsXfHMi9E-sOPv5MEBBuqsnPuwEA",
    authDomain: "quick-utils.firebaseapp.com",
    projectId: "quick-utils",
    storageBucket: "quick-utils.firebasestorage.app",
    messagingSenderId: "761342715921",
    appId: "1:761342715921:web:3f05487a9a40beaccfe9b0"
};

export const PROFILES = {
    alyssa: {
        key: "alyssa",
        displayName: "Alyssa",
        email: "alyssa@mediator.local",
        accent: "indigo"
    },
    devyn: {
        key: "devyn",
        displayName: "Devyn",
        email: "devyn@mediator.local",
        accent: "teal"
    }
};

const app = initializeApp(firebaseConfig, "mediator");
const db = getFirestore(app);
const auth = getAuth(app);

function sanitizeSingleSegmentId(rawId, label = "id") {
    const clean = String(rawId || "").trim();
    if (!clean || clean.includes("/") || clean.includes("\\") || clean === "." || clean === ".." || clean.includes("..")) {
        throw new Error(`Invalid ${label}: "${clean}"`);
    }
    return clean;
}

function assertActiveProfileKey(profileKey) {
    if (profileKey !== "alyssa" && profileKey !== "devyn") {
        throw new Error(`Invalid profileKey: "${String(profileKey || "")}"`);
    }
    const activeProfile = resolveProfileKeyFromEmail(auth.currentUser?.email || "");
    if (!activeProfile || activeProfile !== profileKey) {
        throw new Error("Cross-profile private context access denied.");
    }
    return profileKey;
}

// Even-segment Firestore path builders under AI_Mediator
export function getConfigDoc(docId) {
    return doc(db, "AI_Mediator", "config", "app", sanitizeSingleSegmentId(docId, "config_doc_id"));
}

export function getSharedMemoryDoc(docId) {
    return doc(db, "AI_Mediator", "shared", "memory", sanitizeSingleSegmentId(docId, "memory_doc_id"));
}

export function getSharedFoundationDoc(docSlug) {
    return doc(db, "AI_Mediator", "shared", "foundations", sanitizeSingleSegmentId(docSlug, "doc_slug"));
}

export function getSharedPatternDoc(patternId) {
    return doc(db, "AI_Mediator", "shared", "patterns", sanitizeSingleSegmentId(patternId, "pattern_id"));
}

export function getSharedEpisodeDoc(epId) {
    return doc(db, "AI_Mediator", "shared", "episode_cards", sanitizeSingleSegmentId(epId, "ep_id"));
}

export function getSharedChunkDoc(chunkId) {
    return doc(db, "AI_Mediator", "shared", "raw_chunks", sanitizeSingleSegmentId(chunkId, "chunk_id"));
}

export function getUserProfileDoc(profileKey) {
    return doc(db, "AI_Mediator", "users", profileKey, "profile");
}

export function getUserPrivateContextIndexDoc(profileKey) {
    const safeKey = assertActiveProfileKey(profileKey);
    return doc(db, "AI_Mediator", "users", safeKey, "private_context");
}

export function getUserPrivateContextDoc(profileKey, docSlug) {
    const safeKey = assertActiveProfileKey(profileKey);
    return doc(db, "AI_Mediator", "users", safeKey, "private_context", "docs", sanitizeSingleSegmentId(docSlug, "doc_slug"));
}

export function getUserSessionsCol(profileKey) {
    return collection(db, "AI_Mediator", "users", profileKey, "profile", "sessions");
}

export function getUserSessionDoc(profileKey, sessionId) {
    return doc(db, "AI_Mediator", "users", profileKey, "profile", "sessions", sessionId);
}

export function getSessionMessagesCol(profileKey, sessionId) {
    return collection(db, "AI_Mediator", "users", profileKey, "profile", "sessions", sessionId, "messages");
}

export function getSessionMessageDoc(profileKey, sessionId, msgId) {
    return doc(db, "AI_Mediator", "users", profileKey, "profile", "sessions", sessionId, "messages", msgId);
}

export function resolveProfileKeyFromEmail(email) {
    const lower = String(email || "").trim().toLowerCase();
    if (lower === PROFILES.alyssa.email) return "alyssa";
    if (lower === PROFILES.devyn.email) return "devyn";
    return null;
}

export {
    db,
    auth,
    doc,
    collection,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    onSnapshot,
    query,
    orderBy,
    limit,
    serverTimestamp,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    signOut,
    deleteUser,
    EmailAuthProvider,
    reauthenticateWithCredential,
    updatePassword
};
