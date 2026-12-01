"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabase/client";
import PageHeader from "@/components/layout/PageHeader";
import Section from "@/components/ui/Section";
import Button from "@/components/ui/Button";

type Invite = {
  id: string;
  availability_id: string;
  invite_token: string;
  bcba_user_id: string | null;
  bcba_signed: boolean;
  student_user_id: string | null;
  status: string;
};

type Listing = {
  initials: string;
  city: string | null;
  county: string | null;
  state: string | null;
  available_hours_per_week: number | null;
  available_days: string[] | null;
  summary: string | null;
};

function JoinInvite() {
  const token = useSearchParams().get("token") ?? "";
  const [invite, setInvite] = useState<Invite | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [bcbaName, setBcbaName] = useState<string | null>(null);
  const [userId, setUserId] = useState("");
  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth?.user) {
        window.location.href = `/login?next=${encodeURIComponent(`/dashboard/client-availability/join?token=${token}`)}`;
        return;
      }
      setUserId(auth.user.id);
      if (!token) { setLoading(false); return; }

      const { data: inv } = await supabase
        .from("availability_invites")
        .select("id, availability_id, invite_token, bcba_user_id, bcba_signed, student_user_id, status")
        .eq("invite_token", token)
        .maybeSingle();
      setInvite(inv ?? null);

      if (inv) {
        const [{ data: lst }, { data: prof }] = await Promise.all([
          supabase.from("client_availability")
            .select("initials, city, county, state, available_hours_per_week, available_days, summary")
            .eq("id", inv.availability_id).maybeSingle(),
          inv.bcba_user_id
            ? supabase.from("profiles").select("full_name").eq("id", inv.bcba_user_id).maybeSingle()
            : Promise.resolve({ data: null }),
        ]);
        setListing(lst ?? null);
        setBcbaName((prof as { full_name?: string } | null)?.full_name ?? null);
      }
      setLoading(false);
    }
    load();
  }, [token]);

  async function accept() {
    if (!invite) return;
    setAccepting(true);
    setError(null);
    const { error: err } = await supabase
      .from("availability_invites")
      .update({ student_user_id: userId, status: "accepted" })
      .eq("id", invite.id)
      .is("student_user_id", null);
    if (err) setError(`Could not accept this invite: ${err.message}`);
    else setInvite({ ...invite, student_user_id: userId, status: "accepted" });
    setAccepting(false);
  }

  if (loading) return <p className="p-6 text-gray-400 text-sm">Loading invite...</p>;

  if (!invite) {
    return (
      <Section title="Invite not found">
        <p className="text-sm text-gray-600">This invite link is invalid or has been removed. Ask the BCBA to send you a new link.</p>
        <Link href="/dashboard/client-availability" className="text-sm text-blue-600 underline mt-3 inline-block">Go to the availability board</Link>
      </Section>
    );
  }

  const isMine = invite.student_user_id === userId;
  const takenByOther = !!invite.student_user_id && !isMine;
  const isOwnInvite = invite.bcba_user_id === userId;
  const place = listing ? [listing.city, listing.county, listing.state].filter(Boolean).join(", ") : "";

  return (
    <Section title="Fieldwork invite">
      <div className="space-y-2 text-sm text-gray-700">
        {bcbaName && <p><span className="font-medium">From:</span> {bcbaName}</p>}
        {listing ? (
          <>
            <p><span className="font-medium">Client:</span> {listing.initials}</p>
            {place && <p><span className="font-medium">Location:</span> {place}</p>}
            {listing.available_hours_per_week != null && (
              <p><span className="font-medium">Hours per week:</span> {listing.available_hours_per_week}</p>
            )}
            {listing.available_days?.length ? (
              <p><span className="font-medium">Days:</span> {listing.available_days.join(", ")}</p>
            ) : null}
            {listing.summary && <p className="text-gray-600">{listing.summary}</p>}
          </>
        ) : (
          <p className="text-gray-500">The listing details aren&apos;t available to your account, but you can still accept this invite.</p>
        )}
        <p>
          <span className="font-medium">BCBA signed:</span> {invite.bcba_signed ? "Yes" : "Not yet"}
        </p>
      </div>

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      <div className="mt-4">
        {isOwnInvite ? (
          <p className="text-sm text-gray-500">This is your own invite. Send the link to the student who will accept it.</p>
        ) : isMine ? (
          <p className="text-sm text-green-700 font-medium">You&apos;ve accepted this invite. The BCBA will see it on their Invites tab.</p>
        ) : takenByOther ? (
          <p className="text-sm text-gray-500">Someone else has already accepted this invite.</p>
        ) : (
          <Button onClick={accept} loading={accepting}>Accept invite</Button>
        )}
      </div>
    </Section>
  );
}

export default function JoinAvailabilityInvitePage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Client Availability Invite" />
      <Suspense fallback={<p className="p-6 text-gray-400 text-sm">Loading invite...</p>}>
        <JoinInvite />
      </Suspense>
    </div>
  );
}
