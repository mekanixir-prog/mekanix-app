"use client";
import { useEffect } from "react";
import { useApp } from "@/lib/store";
import { Splash } from "@/components/mek/splash/splash";
import { ModeSelect } from "@/components/mek/splash/mode-select";
import { CustomerApp } from "@/components/mek/customer/customer-app";
import { TechnicianApp } from "@/components/mek/technician/technician-app";
import { AdminApp } from "@/components/mek/admin/admin-app";
import { Onboarding } from "@/components/mek/onboarding";

export default function Home() {
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const jobId = query.get("jobId");
    if (!jobId) return;

    let opened = false;
    let unsubscribe = () => {};
    const openInvoiceWhenReady = () => {
      if (opened) return;
      const state = useApp.getState();
      if (state.bootStage !== "app" || state.portal !== "customer") return;
      opened = true;
      unsubscribe();
      state.go("invoice", { jobId });
      query.delete("jobId");
      query.delete("paymentStatus");
      const remaining = query.toString();
      window.history.replaceState({}, "", remaining ? `/?${remaining}` : "/");
    };

    unsubscribe = useApp.subscribe(openInvoiceWhenReady);
    openInvoiceWhenReady();
    return unsubscribe;
  }, []);

  const bootStage = useApp((s) => s.bootStage);
  const portal = useApp((s) => s.portal);
  const role = useApp((s) => s.role);
  const onboardingRequired = useApp((s) => s.onboardingRequired);

  if (bootStage === "splash") return <Splash />;
  if (bootStage === "mode-select") return <ModeSelect />;

  if (onboardingRequired) return <Onboarding />;

  if (portal === "admin" || role === "ADMIN") return <AdminApp />;
  if (portal === "mechanic" || role === "TECHNICIAN") return <TechnicianApp />;
  return <CustomerApp />;
}
