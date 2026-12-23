-- Add ASTM_E1394 protocol support for clinical laboratory analyzers
ALTER TYPE "IntegrationProtocol" ADD VALUE IF NOT EXISTS 'ASTM_E1394';
