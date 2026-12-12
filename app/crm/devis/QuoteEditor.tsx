"use client";
import { useState } from "react";
import styles from "./quote.module.css";

type Customer = { id: string; name: string; city: string; email: string };
type Line = { name: string; description: string; cents: number };
type Vehicle = { name: string; lines: Line[] };
const catalog: Line[] = [
  {name:"Formule Duo Premium – citadine / berline",description:"Aspiration, plastiques, tableau de bord, vitres, tapis, prélavage, démoustiquage, décontamination ferreuse, lavage microfibre, jantes, séchage, brillant pneus, moteur offert.",cents:16900},
  {name:"Formule Duo Premium – SUV / utilitaire",description:"Intérieur et extérieur, moteur offert.",cents:17900},
  {name:"Formule Extérieur – citadine / berline",description:"Prélavage, démoustiquage, décontamination ferreuse, lavage microfibre, nettoyage des jantes, séchage complet et brillant pneus.",cents:8900},
  {name:"Formule Extérieur – SUV / utilitaire",description:"Prélavage, démoustiquage, décontamination ferreuse, lavage microfibre, jantes, séchage, brillant pneus.",cents:9900},
  {name:"Formule Intérieur – citadine / berline",description:"Aspiration, plastiques, tableau de bord, vitres, tapis et parfum d’ambiance.",cents:8900},
  {name:"Formule Intérieur – SUV",description:"Aspiration, plastiques, tableau de bord, vitres, tapis et parfum d’ambiance.",cents:9900},
  {name:"Formule Intérieur – utilitaire",description:"Aspiration, plastiques, tableau de bord, vitres, tapis et parfum d’ambiance.",cents:10900},
  {name:"Traitement des cuirs",description:"Nettoyage et application d’un lait nourrissant.",cents:3000},
  {name:"Shampoing des sièges",description:"Injection-extraction.",cents:3900},
  {name:"Destructeur d’odeurs",description:"Habitacle et climatisation.",cents:1500},
  {name:"Rénovation des deux phares",description:"Restauration et protection.",cents:6900},
  {name:"Rénovation d’un phare",description:"Restauration et protection.",cents:4000},
  {name:"Poils animaux",description:"Retrait des poils.",cents:3000},
  {name:"Cire hydrophobe",description:"Protection hydrophobe.",cents:1000},
];
const eur=(c:number)=>new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR"}).format(c/100);
const blank=():Vehicle=>({name:"",lines:[]});
const cents=(value:string)=>Math.min(100000000,Math.max(0,Math.round((Number(value)||0)*100)));
export default function QuoteEditor({customers}:{customers:Customer[]}) {
 const [name,setName]=useState("");const [city,setCity]=useState("");const [address,setAddress]=useState("");const [email,setEmail]=useState("");
 const [ref,setRef]=useState("");const [date,setDate]=useState("");const [serviceDate,setServiceDate]=useState("");const [validity,setValidity]=useState("");const [terms,setTerms]=useState("");const [tax,setTax]=useState("");
 const [vehicles,setVehicles]=useState<Vehicle[]>([blank()]);const [discount,setDiscount]=useState(0);const [mode,setMode]=useState("euros");const [note,setNote]=useState("Sous réserve de l’état du véhicule.");
 const subtotal=vehicles.reduce((s,v)=>s+v.lines.reduce((a,l)=>a+l.cents,0),0);
 const reduction=Math.min(subtotal,mode==="percent"?Math.round(subtotal*Math.min(100,discount)/100):cents(String(discount)));
 function edit(i:number,fn:(v:Vehicle)=>Vehicle){setVehicles(old=>old.map((v,j)=>j===i?fn(v):v))}
 function line(i:number,j:number,patch:Partial<Line>){edit(i,v=>({...v,lines:v.lines.map((l,k)=>k===j?{...l,...patch}:l)}))}
 const ready=!!(name.trim()&&address.trim()&&ref.trim()&&date&&validity.trim()&&terms.trim()&&tax.trim()&&vehicles.every(v=>v.name.trim()&&v.lines.length&&v.lines.every(l=>l.name.trim())));
 return <div className={styles.workspace}>
 <section className={styles.controls}>
 <h1>Devis AUTO 9</h1><p>Éditeur PDF — brouillon non enregistré en base.</p>
 <label>Client existant (100 premiers)<select defaultValue="" onChange={e=>{const c=customers.find(x=>x.id===e.target.value);if(c){setName(c.name);setCity(c.city);setEmail(c.email);setAddress("");}}}><option value="">Saisie manuelle</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
 <div className={styles.fields}><label>Nom du client<input value={name} onChange={e=>setName(e.target.value)}/></label><label>Ville<input value={city} onChange={e=>setCity(e.target.value)}/></label><label>Adresse complète<input value={address} onChange={e=>setAddress(e.target.value)}/></label><label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Numéro de devis<input value={ref} onChange={e=>setRef(e.target.value)}/></label><label>Date d’émission<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label><label>Date d’intervention<input type="date" value={serviceDate} onChange={e=>setServiceDate(e.target.value)}/></label><label>Validité<input value={validity} onChange={e=>setValidity(e.target.value)}/></label></div>
 {vehicles.map((v,i)=><div className={styles.vehicleEditor} key={i}><label>Véhicule {i+1}<input value={v.name} onChange={e=>edit(i,x=>({...x,name:e.target.value}))}/></label>
 <label>Ajouter une prestation<select value="" onChange={e=>{if(e.target.value==="")return;const l=catalog[Number(e.target.value)];if(l)edit(i,x=>({...x,lines:[...x.lines,{...l}]}));}}><option value="">Choisir</option>{catalog.map((l,k)=><option key={k} value={k}>{l.name} — {eur(l.cents)}</option>)}</select></label>
 {v.lines.map((l,j)=><div className={styles.fields} key={j}><label>Prestation<input value={l.name} onChange={e=>line(i,j,{name:e.target.value})}/></label><label>Prix en €<input type="number" min="0" step=".01" value={l.cents/100} onChange={e=>line(i,j,{cents:cents(e.target.value)})}/></label><label>Description<textarea value={l.description} onChange={e=>line(i,j,{description:e.target.value})}/></label><button onClick={()=>edit(i,x=>({...x,lines:x.lines.filter((_,k)=>k!==j)}))}>Supprimer la ligne</button></div>)}
 <button onClick={()=>edit(i,x=>({...x,lines:[...x.lines,{name:"",description:"",cents:0}]}))}>+ Prestation libre</button>{vehicles.length>1&&<button onClick={()=>setVehicles(old=>old.filter((_,k)=>k!==i))}>Retirer le véhicule</button>}</div>)}
 <button onClick={()=>setVehicles(old=>[...old,blank()])}>+ Ajouter un véhicule</button>
 <div className={styles.fields}><label>Type de remise<select value={mode} onChange={e=>{setMode(e.target.value);setDiscount(0)}}><option value="euros">Euros</option><option value="percent">Pourcentage</option></select></label><label>Remise<input type="number" min="0" max={mode==="percent"?100:undefined} value={discount} onChange={e=>setDiscount(Math.max(0,Number(e.target.value)||0))}/></label><label>Conditions de règlement<textarea value={terms} onChange={e=>setTerms(e.target.value)}/></label><label>Mentions TVA (à vérifier)<textarea value={tax} onChange={e=>setTax(e.target.value)}/></label><label>Notes<textarea value={note} onChange={e=>setNote(e.target.value)}/></label></div>
 <button className={styles.primary} onClick={()=>window.print()}>{ready?"Imprimer / Enregistrer PDF":"Imprimer le brouillon PDF"}</button><p>{ready?"Vérifie les mentions avant envoi.":"Complète les coordonnées, le numéro, la date, la validité, le règlement et la TVA avant envoi."}</p>
 </section>
 <article id="auto9-quote-print" className={styles.paper}>
 <header className={styles.header}><div><strong>AUTO 9</strong><small>RETROUVEZ LA JOIE DU NEUF</small></div><div>DEVIS / PROPOSITION<small>{ref||"BROUILLON"} · {date||"Date à préciser"}</small></div></header>
 {!ready&&<p className={styles.draft}>BROUILLON — à compléter avant envoi</p>}
 <p className={styles.subtitle}>PRÉPARATION ESTHÉTIQUE AUTOMOBILE MOBILE</p>
 <div className={styles.parties}><div><b>PRESTATAIRE</b><p>AUTO 9 – Nicolas Boucher<br/>6 rue Pitot Prolongée, 30000 Nîmes<br/>SIRET : 924 803 083 00014<br/>06 59 76 29 92 · auto9nimes.com</p></div><div><b>CLIENT</b><p>{name||"Nom à préciser"}<br/>{address}<br/>{city}<br/>{email}</p></div></div>
 <h2>PRÉPARATION ESTHÉTIQUE — {vehicles.length} VÉHICULE(S)</h2><p>Intervention : {serviceDate||"À convenir"}</p>
 {vehicles.map((v,i)=><section className={styles.vehicle} key={i}><h3><span>{String(i+1).padStart(2,"0")} / {v.name||"VÉHICULE"}</span><span>{eur(v.lines.reduce((s,l)=>s+l.cents,0))}</span></h3>{v.lines.map((l,j)=><div className={styles.line} key={j}><b>{l.name||"Prestation"}</b><b>{eur(l.cents)}</b><p>{l.description}</p></div>)}</section>)}
 <div className={styles.sum}><span>Sous-total</span><b>{eur(subtotal)}</b></div><div className={styles.sum}><span>Remise commerciale</span><b>−{eur(reduction)}</b></div><div className={styles.total}><span>TOTAL PROPOSÉ</span><strong>{eur(subtotal-reduction)}</strong></div>
 <p>{note}</p><p>Validité : {validity||"À préciser"}<br/>Règlement : {terms||"À préciser"}<br/>{tax||"Régime de TVA à confirmer"}</p><div className={styles.signature}>Bon pour accord — Date et signature du client</div>
 </article></div>;
}
