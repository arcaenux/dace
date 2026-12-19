import { invoke } from "@tauri-apps/api/core";
export interface ReviewItem { item_type: string; item_id: string; due_at: string; prompt: string; answer: string }
export const listDueReviewItems = () => invoke<ReviewItem[]>("list_due_review_items");
export const rememberReviewItem = (itemType: string, itemId: string) => invoke<void>("remember_review_item", { itemType, itemId });
export const gradeReviewItem = (itemType: string, itemId: string, rating: string) => invoke<void>("grade_review_item", { itemType, itemId, rating });
