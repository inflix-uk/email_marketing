"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Opens the browser's print dialog (choose "Save as PDF" there). See the print styles in globals.css. */
export function PrintButton() {
  return (
    <Button type="button" variant="secondary" onClick={() => window.print()} title="Print this report or save it as a PDF">
      Print / PDF
    </Button>
  );
}

/** "Print report" from the campaigns list opens the report with ?print=1: print once it has loaded. */
export function AutoPrint() {
  useEffect(() => {
    const timer = window.setTimeout(() => window.print(), 600);
    return () => window.clearTimeout(timer);
  }, []);
  return null;
}
