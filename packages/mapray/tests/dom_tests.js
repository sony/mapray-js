import Dom from "../dist/es/util/Dom";


test( "Dom.getBaseUrl", () => {
        expect( Dom.getBaseUrl( "https://a.b.c/d/e/f/" ) ).toEqual( "https://a.b.c/d/e/f/" );
        expect( Dom.getBaseUrl( "https://a.b.c/d/e/f/?a=b&c/d/e"  ) ).toEqual( "https://a.b.c/d/e/f/" );
        expect( Dom.getBaseUrl( "https://a.b.c/d/e/f/#a/b/c/d/e"  ) ).toEqual( "https://a.b.c/d/e/f/" );

        expect( Dom.getBaseUrl( "https://a.b.c/d/e/f/g"  ) ).toEqual( "https://a.b.c/d/e/f/" );
        expect( Dom.getBaseUrl( "https://a.b.c/d/e/f/g?a=b&c/d/e"  ) ).toEqual( "https://a.b.c/d/e/f/" );
        expect( Dom.getBaseUrl( "https://a.b.c/d/e/f/g#a/b/c/d/e"  ) ).toEqual( "https://a.b.c/d/e/f/" );

        expect( () => Dom.getBaseUrl( "" ) ).toThrow( "invalid url" );
});


test( "Dom.resolveUrl", () => {
        expect( Dom.resolveUrl( "https://a.b.c/d/e/f/", "" ) ).toEqual( "https://a.b.c/d/e/f/" );
        expect( Dom.resolveUrl( "https://a.b.c/d/e/f/", "g/h/i" ) ).toEqual( "https://a.b.c/d/e/f/g/h/i" );
        expect( Dom.resolveUrl( "https://a.b.c/d/e/f/", "./g/h/i" ) ).toEqual( "https://a.b.c/d/e/f/./g/h/i" );
        expect( Dom.resolveUrl( "https://a.b.c/d/e/f/", "../g/h/i" ) ).toEqual( "https://a.b.c/d/e/f/../g/h/i" );

        expect( Dom.resolveUrl( "https://a.b.c/d/e/f/", "/g/h/i" ) ).toEqual( "https://a.b.c/g/h/i" );        // host-relative
        expect( Dom.resolveUrl( "https://a.b.c/d/e/f/", "//d.e.f/g/h/i" ) ).toEqual( "https://d.e.f/g/h/i" ); // protocol-relative
});
