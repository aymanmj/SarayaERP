// src/stores/socketStore.ts

import { create } from "zustand";
import { io, Socket } from "socket.io-client";
import { useAuthStore } from "./authStore";
import { useLicenseStore } from "./licenseStore";
import { toast } from "sonner";
import { getSocketUrl } from "../utils/socketUrl";

interface SocketState {
  socket: Socket | null;
  connect: () => void;
  disconnect: () => void;
}

export const useSocketStore = create<SocketState>((set, get) => ({
  socket: null,

  connect: () => {
    const { isAuthenticated, user, currentBranchId } = useAuthStore.getState();
    if (!isAuthenticated || !user || !currentBranchId || get().socket) return;

    // Use automatic URL detection - works in any environment
    const wsUrl = getSocketUrl();
    console.log('🔌 Connecting to socket at:', wsUrl);

    const socket = io(wsUrl, {
      auth: { staffScope: { userId: user.id, hospitalId: currentBranchId } },
      reconnectionAttempts: 5,
      withCredentials: true,
    });

    socket.on("connect", () => {
      console.log("🟢 Connected to Real-time Server");
    });

     
    socket.on("license:updated", (payload: {
      isValid?: boolean;
      subscriptionState?: string;
      enforcementMode?: string;
      isReadOnly?: boolean;
      reason?: string;
    }) => {
      void useLicenseStore.getState().refetchLicenseStatus();
      if (
        payload?.enforcementMode === "HARD_LOCK" ||
        payload?.subscriptionState === "REVOKED" ||
        payload?.isValid === false
      ) {
        toast.error(
          payload?.reason || "تم إيقاف أو إلغاء الاشتراك من لوحة التحكم.",
        );
        if (!window.location.pathname.includes("/activation")) {
          window.location.href = "/activation";
        }
      } else if (
        payload?.isReadOnly ||
        payload?.enforcementMode === "READ_ONLY"
      ) {
        toast.warning(
          payload?.reason ||
            "تم تحويل النظام إلى وضع القراءة فقط بسبب تعليق الاشتراك.",
        );
      }
    });

    socket.on("permissions:updated", () => {
      void useAuthStore.getState().refreshPermissions();
    });

    socket.on("notification", (data: any) => {
      // عرض الإشعار اللحظي
      // data = { title, message, type, link }

      const sound = new Audio("/notification.mp3"); // (تأكد من وضع ملف صوتي في public)
      sound.play().catch(() => {}); // تشغيل صوت خفيف

      if (data.type === "WARNING") {
        toast.warning(data.message, {
          description: data.title,
          action: data.link
            ? {
                label: "عرض",
                onClick: () => (window.location.href = data.link),
              }
            : undefined,
        });
      } else {
        toast.info(data.message, {
          description: data.title,
          action: data.link
            ? {
                label: "عرض",
                onClick: () => (window.location.href = data.link),
              }
            : undefined,
        });
      }
    });

    set({ socket });
  },

  disconnect: () => {
    const socket = get().socket;
    if (socket) {
      socket.disconnect();
      set({ socket: null });
    }
  },
}));
