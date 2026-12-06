"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

// Store links. Set NEXT_PUBLIC_IOS_APP_URL in Vercel to the exact App Store link once it's live.
const IOS_URL = process.env.NEXT_PUBLIC_IOS_APP_URL || "https://apps.apple.com/us/search?term=ABA%20AI%20Assistant";
const ANDROID_URL = process.env.NEXT_PUBLIC_ANDROID_APP_URL || "https://play.google.com/store/apps/details?id=com.abaai.mobile";

export default function DownloadPage() {
  const [device, setDevice] = useState<"ios" | "android" | "other">("other");

  useEffect(() => {
    const ua = navigator.userAgent || "";
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    setDevice(isIOS ? "ios" : isAndroid ? "android" : "other");
  }, []);

  return (
    <main className="min-h-screen bg-gradient-to-b from-blue-50 to-white flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white rounded-3xl shadow-sm border border-gray-100 p-8 text-center">
        <img src="/icon-192.png" alt="" className="w-20 h-20 rounded-2xl mx-auto mb-4" />
        <h1 className="text-2xl font-bold text-gray-900">Get the ABA AI Assistant app</h1>
        <p className="text-gray-500 mt-2 text-sm">
          EVV clock-in, live data collection, session notes and parent updates now live in the mobile app.
        </p>

        <div className="mt-6 space-y-3">
          {device !== "android" && <a href={IOS_URL} className="flex items-center justify-center gap-3 w-full bg-black text-white rounded-xl py-3 font-semibold hover:bg-gray-800">
            <span className="text-xl"></span> Download on the App Store
          </a>}
          {device !== "ios" && <a href={ANDROID_URL} className="flex items-center justify-center gap-3 w-full bg-green-600 text-white rounded-xl py-3 font-semibold hover:bg-green-700">
            <span className="text-xl">▶</span> Get it on Google Play
          </a>}
          <Link href="/app/home" className="flex items-center justify-center w-full border border-gray-300 text-gray-700 rounded-xl py-3 font-semibold hover:bg-gray-50">
            🌐 Use it in your browser instead
          </Link>
        </div>

        <div className="mt-8 pt-6 border-t border-gray-100 text-sm text-gray-500">
          The browser version works without installing anything. The app adds offline visits and push notifications.
          <br />On a computer? Use the full website.
          <Link href="/dashboard" className="block mt-2 text-blue-600 font-semibold hover:underline">Go to the dashboard →</Link>
        </div>
      </div>
    </main>
  );
}
