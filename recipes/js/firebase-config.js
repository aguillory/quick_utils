// Firebase Configuration & Firestore modular SDK v11 imports for Tabular Recipe Cards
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
    serverTimestamp,
    Timestamp
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import {
    getAuth,
    signInAnonymously,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";

export const firebaseConfig = {
    apiKey: "AIzaSyBZEMURsXfHMi9E-sOPv5MEBBuqsnPuwEA",
    authDomain: "quick-utils.firebaseapp.com",
    projectId: "quick-utils",
    storageBucket: "quick-utils.firebasestorage.app",
    messagingSenderId: "761342715921",
    appId: "1:761342715921:web:3f05487a9a40beaccfe9b0"
};

function resolveCurrentEnv() {
    if (typeof window === "undefined") return "test";
    const paramEnv = new URLSearchParams(window.location.search).get("env");
    if (paramEnv === "test" || paramEnv === "prod") return paramEnv;
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1" || window.location.protocol === "file:") {
        return "test";
    }
    return "prod";
}

export const CURRENT_ENV = resolveCurrentEnv();

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

let authInitPromise = null;

export function ensureAuthReady() {
    if (auth.currentUser) {
        return Promise.resolve(auth.currentUser);
    }
    if (!authInitPromise) {
        authInitPromise = new Promise((resolve) => {
            const unsubscribe = onAuthStateChanged(auth, (user) => {
                if (user) {
                    unsubscribe();
                    resolve(user);
                }
            });

            signInAnonymously(auth).catch((err) => {
                console.warn("Anonymous auth warning:", err.message);
                unsubscribe();
                resolve(null);
            });
        });
    }
    return authInitPromise;
}

export function getRecipesCollection() {
    return collection(db, "recipes", CURRENT_ENV, "items");
}

export function getRecipeDoc(recipeId) {
    return doc(db, "recipes", CURRENT_ENV, "items", recipeId);
}

ensureAuthReady();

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
    serverTimestamp,
    Timestamp
};
