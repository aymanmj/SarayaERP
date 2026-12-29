import { lazy } from "react";
import { Route } from "react-router-dom";
import { FeatureRoute } from "../components/FeatureRoute";

const ConsumptionOperationsPage = lazy(() =>
  import("../pages/inventory/ConsumptionOperationsPage").then((m) => ({
    default: m.ConsumptionOperationsPage,
  })),
);
const InventoryDashboardPage = lazy(() =>
  import("../pages/inventory/InventoryDashboardPage").then((m) => ({
    default: m.InventoryDashboardPage,
  })),
);
const InventoryCountListPage = lazy(() =>
  import("../pages/inventory/InventoryCountListPage").then((m) => ({
    default: m.InventoryCountListPage,
  })),
);
const InventoryCountDetailsPage = lazy(() =>
  import("../pages/inventory/InventoryCountDetailsPage").then((m) => ({
    default: m.InventoryCountDetailsPage,
  })),
);
const WarehouseManagementPage = lazy(() =>
  import("../pages/inventory/WarehouseManagementPage").then((m) => ({
    default: m.WarehouseManagementPage,
  })),
);
const InventoryAlertsPage = lazy(() =>
  import("../pages/inventory/InventoryAlertsPage").then((m) => ({
    default: m.InventoryAlertsPage,
  })),
);
const WardStockReturnsPage = lazy(() =>
  import("../pages/inventory/WardStockReturnsPage").then((m) => ({
    default: m.WardStockReturnsPage,
  })),
);

const MaterialRequestsPage = lazy(() =>
  import("../pages/inventory/MaterialRequestsPage").then((m) => ({
    default: m.MaterialRequestsPage,
  })),
);
const CreateMaterialRequestPage = lazy(() =>
  import("../pages/inventory/CreateMaterialRequestPage").then((m) => ({
    default: m.CreateMaterialRequestPage,
  })),
);
const MaterialRequestDetailsPage = lazy(() =>
  import("../pages/inventory/MaterialRequestDetailsPage").then((m) => ({
    default: m.MaterialRequestDetailsPage,
  })),
);

// Procurement
const CreatePurchaseRequestPage = lazy(() =>
  import("../pages/inventory/procurement/CreatePurchaseRequestPage").then((m) => ({
    default: m.CreatePurchaseRequestPage,
  })),
);
const CreateGoodsReceiptPage = lazy(() =>
  import("../pages/inventory/procurement/CreateGoodsReceiptPage").then((m) => ({
    default: m.CreateGoodsReceiptPage,
  })),
);
const PurchaseOrdersPage = lazy(() =>
  import("../pages/inventory/procurement/PurchaseOrdersPage").then((m) => ({
    default: m.PurchaseOrdersPage,
  })),
);
const CreatePurchaseOrderPage = lazy(() =>
  import("../pages/inventory/procurement/CreatePurchaseOrderPage").then((m) => ({
    default: m.CreatePurchaseOrderPage,
  })),
);
const PurchaseOrderDetailPage = lazy(() =>
  import("../pages/inventory/procurement/PurchaseOrderDetailPage").then((m) => ({
    default: m.PurchaseOrderDetailPage,
  })),
);

// Settings & Master Data
const ProductUOMManagementPage = lazy(() =>
  import("../pages/inventory/ProductUOMManagementPage").then((m) => ({
    default: m.ProductUOMManagementPage,
  })),
);
const ItemCategoriesManagementPage = lazy(() =>
  import("../pages/inventory/master-data/ItemCategoriesManagementPage").then((m) => ({
    default: m.ItemCategoriesManagementPage,
  })),
);
const ProductsMasterDataPage = lazy(() =>
  import("../pages/inventory/master-data/ProductsMasterDataPage").then((m) => ({
    default: m.ProductsMasterDataPage,
  })),
);
const UOMManagementPage = lazy(() =>
  import("../pages/inventory/master-data/UOMManagementPage").then((m) => ({
    default: m.UOMManagementPage,
  })),
);

export const InventoryRoutes = (
  <>
    {/* Supply Chain Dashboard */}
    <Route
      path="/inventory/dashboard"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <InventoryDashboardPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/alerts"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <InventoryAlertsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/ward-returns"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <WardStockReturnsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/consumption-operations"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <ConsumptionOperationsPage />
        </FeatureRoute>
      }
    />

    {/* Warehouse Management */}
    <Route
      path="/inventory/warehouses"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <WarehouseManagementPage />
        </FeatureRoute>
      }
    />

    {/* Inventory Counts */}
    <Route
      path="/inventory/counts"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <InventoryCountListPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/counts/:id"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <InventoryCountDetailsPage />
        </FeatureRoute>
      }
    />

    {/* Material Requests */}
    <Route
      path="/inventory/material-requests"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <MaterialRequestsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/material-requests/new"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <CreateMaterialRequestPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/material-requests/:id"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <MaterialRequestDetailsPage />
        </FeatureRoute>
      }
    />

    {/* Procurement */}
    <Route
      path="/inventory/procurement/pr/new"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <CreatePurchaseRequestPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/procurement/grn/new"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <CreateGoodsReceiptPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/orders"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <PurchaseOrdersPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/orders/new"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <CreatePurchaseOrderPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/orders/:id"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <PurchaseOrderDetailPage />
        </FeatureRoute>
      }
    />

    {/* Master Data */}
    <Route
      path="/inventory/settings/product-uoms"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <ProductUOMManagementPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/master-data/categories"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <ItemCategoriesManagementPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/master-data/products"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <ProductsMasterDataPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/master-data/uoms"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <UOMManagementPage />
        </FeatureRoute>
      }
    />
  </>
);

