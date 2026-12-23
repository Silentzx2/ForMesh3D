// Outline · bot · beUI Icons
import type { SVGProps } from "react";

const DRAWING = "<g><g fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M8.25 7.5 H15.75 C18.54 7.5 20.25 9.21 20.25 12 V16 C20.25 18.79 18.54 20.5 15.75 20.5 H8.25 C5.46 20.5 3.75 18.79 3.75 16 V12 C3.75 9.21 5.46 7.5 8.25 7.5 Z\"></path><path d=\"M12 7.5 V4.75\"></path><path d=\"M10 17 H14\"></path></g><g fill=\"currentColor\"><circle cx=\"12\" cy=\"3.5\" r=\"1.1\"></circle><circle cx=\"9\" cy=\"12.75\" r=\"1.1\"></circle><circle cx=\"15\" cy=\"12.75\" r=\"1.1\"></circle></g></g>";

export type OutlineBotIconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  /** Width and height in pixels, or any CSS length. */
  size?: number | string;
  /** Accessible label; leave empty when the icon is decorative. */
  title?: string;
};

export function OutlineBotIcon({ size = 24, title, ...props }: OutlineBotIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...props}
    >
      {title ? <title>{title}</title> : null}
      <g dangerouslySetInnerHTML={{ __html: DRAWING }} />
    </svg>
  );
}
