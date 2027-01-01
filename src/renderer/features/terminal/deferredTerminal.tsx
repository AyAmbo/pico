import { useEffect, useState, type ComponentType } from "react";
import { Spinner } from "../../components/primitives";

// Suspense can hold its fallback for another 300 ms after xterm loads.
// Mount the terminal as soon as the import resolves, using the current props.
export function deferredTerminal<P extends object>(load: () => Promise<ComponentType<P>>) {
  let cached: ComponentType<P> | undefined;
  return function DeferredTerminal(props: P) {
    const [View, setView] = useState<ComponentType<P> | Error | undefined>(() => cached);
    useEffect(() => {
      if (View) return;
      let active = true;
      void load().then(
        (component) => {
          cached = component;
          if (active) setView(() => component);
        },
        (cause) => {
          if (active) setView(new Error("Could not load Terminal.", { cause }));
        },
      );
      return () => {
        active = false;
      };
    }, [View]);
    if (View instanceof Error) throw View;
    return View ? <View {...props} /> : <Spinner />;
  };
}
