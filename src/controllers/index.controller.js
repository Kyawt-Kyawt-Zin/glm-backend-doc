import { Router } from "express";
import userController from "./user.controller.js";
import staffController from "./staff.controller.js";
import categoryController from "./category.controller.js";
import productController from "./product.controller.js";
import catalogController from "./catalog.controller.js";
import productVariantController from "./product-variant.controller.js";
import authController from "./auth.controller.js";
import cartController from "./cart.controller.js";
import orderController from "./order.controller.js";
import deliveryZoneController from "./delivery-zone.controller.js";
import orderChangeRequestController from "./order-change-request.controller.js";
import paymentController from "./payment.controller.js";
import feedbackController from "./feedback.controller.js";
import dashboardController from "./dashboard.controller.js";
import bankAccountController from "./bank-account.controller.js";

const router = Router();

router.use("/users", userController);
router.use("/staff", staffController);
router.use("/categories", categoryController);
router.use("/products", productController);
router.use("/catalog", catalogController);
router.use("/product-variants", productVariantController);
router.use("/auth", authController);
router.use("/cart", cartController);
router.use("/orders", orderController);
router.use("/delivery-zones", deliveryZoneController);
router.use("/order-change-requests", orderChangeRequestController);
router.use("/payments", paymentController);
router.use("/feedback", feedbackController);
router.use("/dashboard", dashboardController);
router.use("/bank-accounts", bankAccountController);

export default router;
