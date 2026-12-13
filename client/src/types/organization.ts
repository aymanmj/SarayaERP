// src/types/organization.ts

export type OrganizationSettings = {
  id: number;
  displayName: string;
  displayNameAr?: string | null;
  displayNameEn?: string | null;
  legalName: string;
  legalNameAr?: string | null;
  legalNameEn?: string | null;
  address: string;
  phone: string;
  email: string;
  website: string;
  logoUrl: string | null;
  printHeaderFooter?: boolean;
  mpiEnableFederation?: boolean;
  mpiRequirePatientOTP?: boolean;
  inventoryRequireMaterialRequestApproval?: boolean;
  inventoryAutoFefoAllocation?: boolean;
};

export interface Branch {
  id: number;
  code: string;
  name: string;
  isCurrent?: boolean;
  city?: string | null;
  patientCount?: number;
  isActive?: boolean;
}

