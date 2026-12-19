import { useEffect, useState } from "react";
import { listDueReviewItems, gradeReviewItem, type ReviewItem } from "./reviewApi.ts";
export function DailyReviewExtra() {
  const [items,setItems]=useState<ReviewItem[]>([]); const [index,setIndex]=useState(0); const [revealed,setRevealed]=useState(false);
  const load=()=>void listDueReviewItems().then(setItems).catch(()=>setItems([]));
  useEffect(()=>{load()},[]);
  const item=items[index];
  const grade=async(rating:string)=>{if(!item)return;await gradeReviewItem(item.item_type,item.item_id,rating);setRevealed(false);load();setIndex(0)};
  return <section className="daily-review" aria-label="Daily review"><h2>Daily review</h2>{!item?<p>Nothing due today. Your notes will be here when it is time to revisit them.</p>:<><p>{item.prompt}</p>{revealed&&<p>{item.answer}</p>}<button type="button" onClick={()=>setRevealed(true)}>{revealed?"Answer revealed":"Reveal"}</button>{revealed&&<div>{["again","hard","good","easy"].map(x=><button key={x} type="button" onClick={()=>void grade(x)}>{x[0].toUpperCase()+x.slice(1)}</button>)}</div>}</>}</section>;
}
