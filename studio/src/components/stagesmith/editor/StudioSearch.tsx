import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Check, Code2, FileText, MonitorPlay, Moon, QrCode, Save } from "lucide-react";
import type { SlideEntry } from "@/lib/stagesmith/types";

type Props = {
  slides: SlideEntry[];
  current: string | null;
  select: (id: string) => void;
  close: () => void;
  present: () => void;
  theme: () => void;
  code: () => void;
  remote: () => void;
  save: () => void;
};

export function StudioSearch(props: Props) {
  const run = (action: () => void) => () => {
    props.close();
    action();
  };
  const actions = [
    ["Present from current slide", MonitorPlay, props.present],
    ["Toggle code editor", Code2, props.code],
    ["Save changes", Save, props.save],
    ["Switch studio theme", Moon, props.theme],
    ["Connect phone remote", QrCode, props.remote],
  ] as const;
  return (
    <Dialog open onOpenChange={open => { if (!open) props.close(); }}>
      <DialogContent className="ss-search" aria-describedby={undefined} showCloseButton={false}>
        <DialogTitle className="sr-only">Find slides and actions</DialogTitle>
        <Command label="Studio search">
          <CommandInput placeholder="Find a slide or action…" />
          <CommandList>
            <CommandEmpty>No matching slides or actions</CommandEmpty>
            <CommandGroup heading="Slides">
              {props.slides.map((slide, i) => (
                <CommandItem key={slide.id} value={`${i + 1} ${slide.label} ${slide.id}`} onSelect={run(() => props.select(slide.id))}>
                  <FileText size={15} />
                  <span className="ss-mono">{String(i + 1).padStart(2, "0")}</span>
                  <span className="truncate">{slide.label}</span>
                  {props.current === slide.id && <Check size={15} className="ml-auto" />}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Actions">
              {actions.map(([label, Icon, action]) => (
                <CommandItem key={label} value={label} onSelect={run(action)}><Icon size={15} />{label}</CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
