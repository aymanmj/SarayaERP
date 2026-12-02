import axios from "axios";

export type ActorType =
  | "PROVIDER"
  | "PAYER"
  | "CLEARINGHOUSE_OPERATOR"
  | "REGULATOR";

export interface ActorProfile {
  id: number;
  username: string;
  fullName: string;
  actorType: ActorType;
  role: string;
  providerOrgId?: number | null;
  payerOrgId?: number | null;
  provider?: { id: number; code: string; nameAr: string; hisVendor: string } | null;
  payer?: { id: number; code: string; nameAr: string; payerType: string } | null;
}

export const clhApi = axios.create({
  baseURL: "/api/v1",
});

clhApi.interceptors.request.use((config) => {
  const token = localStorage.getItem("clh_token");
  if (token) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});
